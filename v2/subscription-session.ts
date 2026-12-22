import { join, resolve } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { isSubscriptionModel, subscriptionRoute } from "./subscription-policy.js";

/** Resolves the operator-owned dedicated profile without a model or path override flag. */
export function subscriptionProfile() {
  if (!process.env.LOCALAPPDATA) {
    throw new Error("The dedicated Pi subscription profile requires LOCALAPPDATA");
  }
  return resolve(process.env.LOCALAPPDATA, "agentic-sdlc", "pi-subscription");
}
export const SubscriptionBlock = {
  Disabled: "subscription_disabled",
  Reauthenticate: "subscription_reauthentication_required",
  ModelUnavailable: "subscription_model_unavailable",
} as const;

/** A safe, actionable checkpoint reason that never persists native credential diagnostics. */
export type SubscriptionBlock = (typeof SubscriptionBlock)[keyof typeof SubscriptionBlock];

/** Selects the fixed physical catalog model with matched native OAuth subscription metadata. */
export async function initializeSubscription(profile: string, signal: AbortSignal) {
  let runtime: ModelRuntime | undefined;
  try {
    runtime = await ModelRuntime.create({
      authPath: join(profile, "auth.json"),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
      signal,
    });
    const credentials = await runtime.listCredentials({ signal });
    if (
      credentials.length !== 1 ||
      credentials[0]?.providerId !== subscriptionRoute.provider ||
      credentials[0]?.type !== "oauth"
    ) {
      return { blocker: SubscriptionBlock.Disabled } as const;
    }
    await runtime.refresh({ providers: [subscriptionRoute.provider], allowNetwork: false, signal });
    const model = runtime.getPhysicalModel(subscriptionRoute.provider, subscriptionRoute.model);
    if (!model || !isSubscriptionModel(model)) {
      return { blocker: SubscriptionBlock.ModelUnavailable } as const;
    }
    const provider = runtime.getProvider(subscriptionRoute.provider);
    if (
      !runtime.isUsingOAuth(subscriptionRoute.provider) ||
      !runtime.isUsingSubscription(subscriptionRoute.provider) ||
      provider?.auth.apiKey !== undefined
    ) {
      return { blocker: SubscriptionBlock.Disabled } as const;
    }
    const auth = await runtime.getAuth(model, { signal });
    if (auth?.source !== "OAuth") {
      return { blocker: SubscriptionBlock.Reauthenticate } as const;
    }
    return { pi: { profile, modelRuntime: runtime, model } } as const;
  } catch {
    signal.throwIfAborted();
    return { blocker: SubscriptionBlock.Reauthenticate } as const;
  } finally {
    await runtime?.settleCredentialWrites();
  }
}
