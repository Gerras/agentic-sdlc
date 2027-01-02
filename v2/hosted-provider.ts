import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { type Api, InMemoryCredentialStore, type Model } from "@earendil-works/pi-ai";
import { ModelRuntime, readStoredCredential } from "@earendil-works/pi-coding-agent";

// Only these physical Pi models have a controlled Responses transport qualification.
export const hostedModels = [
  { provider: "xai", id: "grok-4.3", baseUrl: "https://api.x.ai/v1", prefix: "xai-" },
  { provider: "openai", id: "gpt-5.4-mini", baseUrl: "https://api.openai.com/v1", prefix: "sk-" },
] as const;
export const hostedApi = "openai-responses";
export const hostedHint = "Check the selected Pi model and its stored API key.";

/** A qualified API-key choice in the pinned Pi catalog. */
export type HostedModel = (typeof hostedModels)[number];

/** Maps only qualified physical model IDs to the credential and transport policy. */
export function hostedChoice(selection: string) {
  return hostedModels.find((entry) => selection === `${entry.provider}/${entry.id}`);
}

/** Refuses virtual models, header overrides and alternate hosts even if the model ID matches. */
export function requireHostedModel(model: Model<Api>) {
  const choice = hostedChoice(`${model.provider}/${model.id}`);
  if (!choice || model.api !== hostedApi || model.baseUrl !== choice.baseUrl || model.headers) {
    throw new Error(hostedHint);
  }
}

/** Rejects linked profile entries before allowing Pi to read or write trusted operator settings. */
export function hostedProfile() {
  if (!isAbsolute(homedir())) {
    throw new Error(hostedHint);
  }
  const parent = join(realpathSync(homedir()), ".agentic-sdlc");
  const profile = join(parent, "pi");
  for (const directory of [parent, profile]) {
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) {
      throw new Error(hostedHint);
    }
  }
  for (const name of ["auth.json", "settings.json"]) {
    const file = lstatSync(join(profile, name), { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) {
      throw new Error(hostedHint);
    }
  }
  return profile;
}

/** Allows literal API keys only. An OAuth credential, environment reference or command is ineligible. */
export function validKey(choice: HostedModel, key: unknown): key is string {
  return typeof key === "string" && key.startsWith(choice.prefix) && /^[a-zA-Z0-9._-]+$/u.test(key);
}

/** Uses the SDK's unresolved read so stored command references cannot execute or fall back to env. */
export function hostedKey(choice: HostedModel) {
  const credential = readStoredCredential(choice.provider, join(hostedProfile(), "auth.json"));
  return credential?.type === "api_key" && validKey(choice, credential.key)
    ? credential.key
    : undefined;
}

/** Resolves a physical model offline. Only active dispatch unlocks the selected API key. */
export async function hostedPi(profile: string, choice: HostedModel, activate: boolean) {
  if (profile !== hostedProfile()) {
    throw new Error(hostedHint);
  }
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const model = modelRuntime.getPhysicalModel(choice.provider, choice.id);
  if (!model || model.baseUrl !== choice.baseUrl) {
    throw new Error(hostedHint);
  }
  requireHostedModel(model);
  if (activate) {
    const key = hostedKey(choice);
    if (!key) {
      throw new Error(hostedHint);
    }
    await modelRuntime.setRuntimeApiKey(choice.provider, key);
    const resolved = await modelRuntime.getAuth(model);
    if (resolved?.auth.apiKey !== key || modelRuntime.isUsingSubscription(choice.provider)) {
      throw new Error(hostedHint);
    }
  }
  return { modelRuntime, model, profile };
}
