import { join } from "node:path";
import { ModelRuntime, readStoredCredential } from "@earendil-works/pi-coding-agent";
import { withChatGPTAuth } from "./subscription-network.js";

export const openAI = "openai";
export const publicOpenAI = "https://api.openai.com/v1";
export const chatGPTLabel = "Sign in with ChatGPT";
export const chatGPTHint =
  "Check ChatGPT plan access. Choose Sign in with ChatGPT again. No API key fallback.";
export const planFile = "chatgpt.json";
const planScope = "chatgpt.tokens.use.direct";
// These physical model IDs are subscription-only. The paid picker has a disjoint list.
export const planModels = ["gpt-6.2-sol", "gpt-5.4"] as const;

/** Billing is fixed by the selected provider and physical ID across setup, dispatch and resume. */
export function planModel(provider: string, id: string) {
  return provider === openAI && planModels.some((name) => name === id);
}

/** Inspect the dedicated native credential without resolving commands or environment variables. */
export function planCredential(profile: string) {
  const value = readStoredCredential(openAI, join(profile, planFile));
  if (value === undefined) {
    return;
  }
  if (
    value.type !== "oauth" ||
    typeof value.clientId !== "string" ||
    !value.clientId ||
    !Array.isArray(value.scopes) ||
    !value.scopes.includes(planScope) ||
    !value.access ||
    value.access.startsWith("sk-") ||
    !value.refresh ||
    !Number.isFinite(value.expires)
  ) {
    throw new Error(chatGPTHint);
  }
  return value;
}

/** Retain Pi's OAuth login, storage and locked refresh. Remove the ambient API key source. */
export async function planRuntime(profile: string) {
  planCredential(profile);
  const runtime = await ModelRuntime.create({
    authPath: join(profile, planFile),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const provider = runtime.getProvider(openAI);
  const oauth = provider?.auth.oauth;
  if (!provider || !oauth?.isSubscription) {
    throw new Error(chatGPTHint);
  }
  runtime.registerNativeProvider({
    ...provider,
    auth: {
      oauth: {
        ...oauth,
        login: (interaction, options) => withChatGPTAuth(() => oauth.login(interaction, options)),
        refresh: (credential, signal) => withChatGPTAuth(() => oauth.refresh(credential, signal)),
      },
    },
  });
  await runtime.refresh({ providers: [openAI], allowNetwork: false });
  if (runtime.getProvider(openAI)?.auth.apiKey) {
    throw new Error(chatGPTHint);
  }
  return runtime;
}

/** Refuse a stale credential or an SDK override before reserving or submitting a role request. */
export function requirePlanBearer(profile: string, authorization: string | null) {
  const credential = planCredential(profile);
  if (
    !credential ||
    credential.expires <= Date.now() ||
    authorization !== `Bearer ${credential.access}`
  ) {
    throw new Error(chatGPTHint);
  }
}

/** Resolve this account's public Responses token using Pi. Never put it in run evidence. */
export async function planAccess(profile: string) {
  try {
    const runtime = await planRuntime(profile);
    try {
      if (!runtime.isUsingOAuth(openAI) || !runtime.isUsingSubscription(openAI)) {
        throw new Error(chatGPTHint);
      }
      const auth = await runtime.getAuth(openAI);
      if (auth?.source !== "OAuth" || !auth.auth.apiKey) {
        throw new Error(chatGPTHint);
      }
      const authorization = `Bearer ${auth.auth.apiKey}`;
      requirePlanBearer(profile, authorization);
      return { runtime, authorization };
    } finally {
      await runtime.settleCredentialWrites();
    }
  } catch {
    throw new Error(chatGPTHint);
  }
}

/** Keep only the account-visible models also qualified for the ordinary Pi tool loop. */
export async function availablePlanModels(profile: string) {
  const { authorization, runtime } = await planAccess(profile);
  const response = await fetch(`${publicOpenAI}/models`, {
    headers: { authorization },
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(chatGPTHint);
  }
  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("models" in data) || !Array.isArray(data.models)) {
    throw new Error(chatGPTHint);
  }
  const available = new Map<string, string>();
  const entries: unknown[] = data.models;
  for (const item of entries) {
    if (
      item &&
      typeof item === "object" &&
      "visibility" in item &&
      item.visibility === "list" &&
      "slug" in item &&
      typeof item.slug === "string" &&
      planModel(openAI, item.slug) &&
      "display_name" in item &&
      typeof item.display_name === "string" &&
      runtime.getPhysicalModel(openAI, item.slug)
    ) {
      available.set(item.slug, item.display_name);
    }
  }
  if (available.size === 0) {
    throw new Error(chatGPTHint);
  }
  return available;
}
