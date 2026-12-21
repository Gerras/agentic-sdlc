import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { BudgetAccess } from "./inference-access.js";
import type { SendOrigin } from "./inference-budget.js";
import { MessageRole, type Role } from "./roles.js";

const providerRetryLimit = 1;
export const sendIdentityHeader = "x-agentic-sdlc-send-id";

/** Computes the only qualified inference URL from the admitted native model base. */
export function inferenceEndpoint(baseUrl: string) {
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
function observedUsage(chunk: unknown): boolean | undefined {
  if (!chunk || typeof chunk !== "object") {
    return undefined;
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
) {
  const selected = session.model;
  if (selected?.api !== "openai-completions" || inferenceEndpoint(selected.baseUrl) !== endpoint) {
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
      inferenceEndpoint(model.baseUrl) !== endpoint ||
      active
    ) {
      throw new Error("Unqualified Pi inference route, fallback or concurrent stream");
    }
    const observation: StreamReceipt = { usageSeen: false };
    active = observation;
    return original(model, transcript, {
      ...options,
      maxRetries: providerRetryLimit,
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
          actual.model !== origin.model
        ) {
          throw new Error("Unqualified native inference payload model");
        }
        return actual;
      },
      onProviderStreamEvent: async (chunk, requestModel) => {
        const observed = observedUsage(chunk);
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
        const id = await budget.reserve(origin);
        let outbound: Request;
        try {
          const headers = new Headers(request.headers);
          headers.set(sendIdentityHeader, id);
          // Node fetch can retry HTTP 421 internally with a replayable body.
          // Pass the original body as a one-shot stream to prevent a second HTTP attempt.
          if (!request.body) {
            throw new Error("Missing inference request body");
          }
          outbound = new Request(request, {
            headers,
            body: request.body,
            redirect: "error",
            signal,
            // Node's native Request supports duplex for one-shot streams.
            ...{ duplex: "half" as const },
          });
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
        const response = await fetch(outbound);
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
