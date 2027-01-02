import { join } from "node:path";
import { InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { artifactDigest } from "./bindings.js";
import { planAccess, planModel } from "./chatgpt.js";
import {
  hostedApi,
  hostedChoice,
  hostedHint,
  hostedKey,
  hostedPi,
  hostedProfile,
} from "./hosted-provider.js";

/** Resolves the allowed local model using the native catalog without contacting a provider. */
function localModel(modelRuntime: ModelRuntime, selection: string) {
  const [provider, modelId, ...rest] = selection.split("/");
  const model =
    provider && modelId && rest.length === 0 ? modelRuntime.getModel(provider, modelId) : undefined;
  if (
    model?.api !== "openai-completions" ||
    model.provider !== provider ||
    model.id !== modelId ||
    !/^http:\/\/127\.0\.0\.1:\d+\//u.test(model.baseUrl)
  ) {
    throw new Error("Pi initialization requires an available loopback qualification model");
  }
  return model;
}

/** Resolves the trusted route for start identity without loading or refreshing credentials. */
export async function resolvePiModel(profile: string, selection: string) {
  const choice = hostedChoice(selection);
  if (choice) {
    return (await hostedPi(profile, choice, false)).model;
  }
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsStore: new InMemoryModelsStore(),
    modelsPath: join(profile, "models.json"),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  return localModel(modelRuntime, selection);
}

/** Initializes only the selected provider before any session receives a prompt. */
export async function initializePi(profile: string, selection: string) {
  const choice = hostedChoice(selection);
  if (choice) {
    return hostedPi(profile, choice, true);
  }
  const modelRuntime = await ModelRuntime.create({
    authPath: join(profile, "auth.json"),
    modelsPath: join(profile, "models.json"),
    allowModelNetwork: false,
  });
  const model = localModel(modelRuntime, selection);
  if (!(await modelRuntime.getAuth(model))) {
    throw new Error("Pi initialization requires an available loopback qualification model");
  }
  return { modelRuntime, model, profile };
}

/** Pins subscription billing explicitly while preserving all existing paid and loopback receipts. */
export function routeDigest(model: Awaited<ReturnType<typeof resolvePiModel>>) {
  return artifactDigest(
    planModel(model.provider, model.id) && model.api === hostedApi
      ? { model, billing: "chatgpt-plan" }
      : model,
  );
}

/** Checks the original hosted credential before releasing a pause or consuming a scoped decision. */
export async function requireHostedAccess(admission: {
  profile: string;
  model: string;
  modelDigest?: string;
}) {
  const choice = hostedChoice(admission.model);
  if (!choice) {
    return;
  }
  if (admission.profile !== hostedProfile()) {
    throw new Error(hostedHint);
  }
  if ("plan" in choice) {
    const selected = await resolvePiModel(admission.profile, admission.model);
    if (routeDigest(selected) !== admission.modelDigest) {
      throw new Error(hostedHint);
    }
    await planAccess(admission.profile);
    return;
  }
  if (!hostedKey(choice)) {
    throw new Error(hostedHint);
  }
}
