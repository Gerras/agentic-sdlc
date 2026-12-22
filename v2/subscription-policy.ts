import type { Api, Model } from "@earendil-works/pi-ai";

export const subscriptionRoute = {
  provider: "openai-codex",
  api: "openai-codex-responses",
  model: "gpt-6.2-sol",
  baseUrl: "https://chatgpt.com/backend-api",
  endpoint: "https://chatgpt.com/backend-api/codex/responses",
  effort: "medium",
  authMode: "subscription-oauth",
  transport: "sse",
  maximumSubmissions: 1,
  maximumRetries: 0,
} as const;

const probeMessageRole = { Developer: "developer", User: "user" } as const;

/** The exact route admitted to one qualification task, retained even after restart. */
export type SubscriptionRoute = typeof subscriptionRoute;

/** Validates the stored route shape without relabeling an earlier model or effort. */
export function storedSubscriptionRoute(value: unknown): SubscriptionRoute {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.entries(subscriptionRoute).every(
      ([key, expected]) => typeof Reflect.get(value, key) === typeof expected,
    ) ||
    Object.keys(value).length !== Object.keys(subscriptionRoute).length
  ) {
    throw new Error("Invalid stored subscription route");
  }
  // Native task input is written by our admission. Preserve its earlier values for reporting.
  return value as SubscriptionRoute;
}
/** Requires the originally admitted route to be identical to the currently qualified route. */
export function currentSubscriptionRoute(route: SubscriptionRoute) {
  return (
    Object.entries(subscriptionRoute).every(([key, value]) => Reflect.get(route, key) === value) &&
    Object.keys(route).length === Object.keys(subscriptionRoute).length
  );
}

export const probeSystem = "You are performing a connectivity qualification. Reply briefly.";
export const probePrompt = "Reply with the word READY.";

/** Only the built-in physical subscription route can enter the no-tool qualification. */
export function isSubscriptionModel(model: Model<Api> | undefined) {
  return (
    model?.provider === subscriptionRoute.provider &&
    model.api === subscriptionRoute.api &&
    model.id === subscriptionRoute.model &&
    model.baseUrl === subscriptionRoute.baseUrl &&
    model.thinkingLevelMap?.medium === subscriptionRoute.effort &&
    model.headers === undefined
  );
}

/** Fail closed if native payload generation adds another context, tool, route or billing option. */
export function requireProbePayload(value: unknown) {
  if (!value || typeof value !== "object") {
    throw new Error("Invalid subscription qualification payload");
  }
  const allowed = new Set([
    "model",
    "store",
    "stream",
    "input",
    "reasoning",
    "text",
    "include",
    "tool_choice",
    "parallel_tool_calls",
    "prompt_cache_key",
    "max_output_tokens",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error("Unqualified subscription payload fields");
  }
  if (
    !("model" in value) ||
    value.model !== subscriptionRoute.model ||
    !("store" in value) ||
    value.store !== false ||
    !("stream" in value) ||
    value.stream !== true ||
    !("input" in value) ||
    JSON.stringify(value.input) !==
      JSON.stringify([
        { role: probeMessageRole.Developer, content: probeSystem },
        { role: probeMessageRole.User, content: [{ type: "input_text", text: probePrompt }] },
      ]) ||
    !("reasoning" in value) ||
    !value.reasoning ||
    typeof value.reasoning !== "object" ||
    !("effort" in value.reasoning) ||
    value.reasoning.effort !== subscriptionRoute.effort ||
    ("prompt_cache_key" in value && value.prompt_cache_key !== undefined)
  ) {
    throw new Error("Unqualified subscription model, effort or prompt");
  }
}
