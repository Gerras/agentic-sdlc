import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { planModel, requirePlanBearer } from "./chatgpt.js";
import {
  hostedApi,
  hostedModels,
  hostedProfile,
  requireHostedModel,
  requireHostedPayload,
} from "./hosted-provider.js";
import type { BudgetAccess } from "./inference-access.js";
import type { SendOrigin } from "./inference-budget.js";
import { type PilotPayload, requirePilotPayload } from "./pilot-prompt.js";
import { MessageRole, Role } from "./roles.js";
import { oneShotRequest, submitSubscription } from "./subscription-network.js";
import {
  isSubscriptionModel,
  requireProbePayload,
  subscriptionRoute,
} from "./subscription-policy.js";

const providerRetryLimit = 1;
export const sendIdentityHeader = "x-agentic-sdlc-send-id";

/** Computes the only qualified inference URL from the admitted native model base. */
export function inferenceEndpoint(baseUrl: string) {
  if (hostedModels.some((choice) => choice.baseUrl === baseUrl)) {
    return `${baseUrl}/responses`;
  }
  return new URL("chat/completions", `${baseUrl.replace(/\/$/u, "")}/`).href;
}

/** Validates the presence of provider-reported counts rather than Pi's initialized zero usage. */
function usagePresent(value: unknown) {
  return (
    !!value &&
    typeof value === "object" &&
    "prompt_tokens" in value &&
    typeof value.prompt_tokens === "number" &&
    Number.isFinite(value.prompt_tokens) &&
    value.prompt_tokens >= 0 &&
    "completion_tokens" in value &&
    typeof value.completion_tokens === "number" &&
    Number.isFinite(value.completion_tokens) &&
    value.completion_tokens >= 0
  );
}

/** Recognizes the last usage supplied in either location that the native adapter parses. */
function observedUsage(chunk: unknown, responses: boolean): boolean | undefined {
  if (!chunk || typeof chunk !== "object") {
    return undefined;
  }
  if (responses) {
    if (
      !("type" in chunk) ||
      !["response.completed", "response.done", "response.incomplete"].includes(String(chunk.type))
    ) {
      return undefined;
    }
    if (
      !("response" in chunk) ||
      !chunk.response ||
      typeof chunk.response !== "object" ||
      !("usage" in chunk.response) ||
      !chunk.response.usage ||
      typeof chunk.response.usage !== "object"
    ) {
      return false;
    }
    const usage = chunk.response.usage;
    return ["input_tokens", "output_tokens", "total_tokens"].every((key) => {
      const count = Reflect.get(usage, key);
      return Number.isSafeInteger(count) && count >= 0;
    });
  }
  if ("usage" in chunk && chunk.usage) {
    return usagePresent(chunk.usage);
  }
  const choice: unknown =
    "choices" in chunk && Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
  if (choice && typeof choice === "object" && "usage" in choice && choice.usage) {
    return usagePresent(choice.usage);
  }
  return undefined;
}
/** Evidence for the current stream's single successful native HTTP fetch. */
type StreamReceipt = {
  response?: { id: string; status: number };
  usageSeen: boolean;
};

/** Bounds the SDK's actual native fetches and observes completion via its awaited assistant event. */
export function bindInference(
  session: AgentSession,
  budget: BudgetAccess,
  role: Role,
  invocationId: string,
  endpoint: string,
  pilot?: PilotPayload,
) {
  const selected = session.model;
  const hosted = selected?.api === hostedApi;
  if (hosted) {
    requireHostedModel(selected);
  }
  const subscription = role === Role.SubscriptionProbe || pilot !== undefined;
  if (
    !selected ||
    (subscription
      ? !isSubscriptionModel(selected) || endpoint !== subscriptionRoute.endpoint
      : (!hosted && selected.api !== "openai-completions") ||
        inferenceEndpoint(selected.baseUrl) !== endpoint)
  ) {
    throw new Error("Pi inference route differs from admission");
  }
  const origin: SendOrigin = {
    invocationId,
    role,
    sessionId: session.sessionId,
    endpoint,
    provider: selected.provider,
    model: selected.id,
  };
  const original = session.agent.streamFunction;
  let active: StreamReceipt | undefined;
  session.agent.streamFunction = (model, transcript, options) => {
    if (
      model.provider !== origin.provider ||
      model.id !== origin.model ||
      model.api !== selected.api ||
      (subscription
        ? !isSubscriptionModel(model)
        : inferenceEndpoint(model.baseUrl) !== endpoint) ||
      active
    ) {
      throw new Error("Unqualified Pi inference route, fallback or concurrent stream");
    }
    if (
      (subscription || hosted) &&
      (options?.apiKey !== undefined ||
        options?.headers !== undefined ||
        options?.env !== undefined)
    ) {
      throw new Error("Unqualified provider auth override");
    }
    const observation: StreamReceipt = { usageSeen: false };
    active = observation;
    return original(model, transcript, {
      ...options,
      maxRetries: subscription || hosted ? subscriptionRoute.maximumRetries : providerRetryLimit,
      transport: "sse",
      cacheRetention: "none",
      onPayload: async (payload, requestModel) => {
        const actual = (await options?.onPayload?.(payload, requestModel)) ?? payload;
        if (
          requestModel.provider !== origin.provider ||
          requestModel.id !== origin.model ||
          !actual ||
          typeof actual !== "object" ||
          !("model" in actual) ||
          actual.model !== origin.model ||
          (subscription && !isSubscriptionModel(requestModel))
        ) {
          throw new Error("Unqualified native inference payload model");
        }
        if (hosted) {
          requireHostedPayload(actual, role, session);
        } else if (pilot) {
          requirePilotPayload(actual, pilot);
        } else if (subscription) {
          requireProbePayload(actual);
        }
        return actual;
      },
      onProviderStreamEvent: async (chunk, requestModel) => {
        const observed = observedUsage(chunk, subscription || hosted);
        if (observed !== undefined) {
          observation.usageSeen = observed;
        }
        await options?.onProviderStreamEvent?.(chunk, requestModel);
      },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.method !== "POST" || request.url !== endpoint) {
          throw new Error("Unqualified inference HTTP request");
        }
        const signal = AbortSignal.any([request.signal, budget.signal]);
        if (hosted && planModel(origin.provider, origin.model)) {
          requirePlanBearer(hostedProfile(), request.headers.get("authorization"));
        }
        const id = await budget.reserve(origin);
        let outbound: Request;
        try {
          const headers = new Headers(request.headers);
          if (hosted) {
            headers.delete("openai-organization");
            headers.delete("openai-project");
          }
          headers.set(sendIdentityHeader, id);
          outbound = oneShotRequest(request, headers, signal);
        } catch (error) {
          await budget.release(id);
          throw error;
        }
        // This is the only proof of an unused reservation: native fetch has not been entered.
        if (signal.aborted) {
          await budget.release(id);
          signal.throwIfAborted();
        }
        // Once invoked, a thrown transport error is uncertain, including redirect failures.
        const response = subscription ? await submitSubscription(outbound) : await fetch(outbound);
        if (!response.ok) {
          await budget.settle(id, response.status, null);
        } else {
          observation.response = { id, status: response.status };
        }
        return response;
      },
    });
  };
  // Pi awaits assistant message_end listeners before running tools or the next native stream.
  // Intermediate updates remain streamed to the original SDK consumers.
  return session.agent.subscribe(async (event) => {
    if (event.type !== "message_end" || event.message.role !== MessageRole.Assistant || !active) {
      return;
    }
    const observation = active;
    active = undefined;
    const message = event.message;
    if (
      !observation.response ||
      message.stopReason === "error" ||
      message.stopReason === "aborted"
    ) {
      return;
    }
    const { input, output, cacheRead, cacheWrite, totalTokens } = message.usage;
    const counts = { input, output, cacheRead, cacheWrite, totalTokens };
    const valid = Object.values(counts).every((value) => Number.isSafeInteger(value) && value >= 0);
    const usage = observation.usageSeen && valid ? counts : null;
    await budget.settle(observation.response.id, observation.response.status, usage);
  });
}
