import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { chatGPTHint } from "./chatgpt.js";
import { chooseHosted } from "./cli-login.js";
import { pickRow } from "./cli-picker.js";
import { chatGPTSelection, hostedApi, hostedHint } from "./hosted-provider.js";
import { inferenceEndpoint } from "./inference-transport.js";
import { routeDigest } from "./pi-model.js";
import { safeLabel } from "./progress-activity.js";
import { resolvePiModel } from "./roles.js";
import { outside } from "./start-inputs.js";

export const profileHint = "Check the external Pi profile and local loopback model.";

/** Refuses a project-supplied profile, including file replacements during confirmation. */
function localProfile(project: string, directory: string) {
  const profile = realpathSync(directory);
  if (!isAbsolute(directory) || !outside(project, profile)) {
    throw new Error("Expected an external profile");
  }
  for (const name of ["models.json", "auth.json"]) {
    const file = lstatSync(join(profile, name), { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) {
      throw new Error("Expected ordinary profile files");
    }
  }
  return profile;
}

/** Resolves the displayed route through Pi's offline model catalog. */
export async function displayedRoute(
  project: string,
  directory: string,
  model: string,
  hosted = false,
) {
  const profile = localProfile(project, directory);
  const selected = await resolvePiModel(profile, model);
  if ((selected.api === hostedApi) !== hosted) {
    throw new Error(profileHint);
  }
  return {
    profile,
    model,
    expectedModelDigest: routeDigest(selected),
    endpoint: inferenceEndpoint(selected.baseUrl),
  };
}

const Choice = { Cancel: "Cancel", Change: "Change model or key" } as const;

/** Gets consent for a displayed provider, physical model and budget before any run is admitted. */
export async function authorizeModel(
  project: string,
  title: string,
  limit: number,
  action = "Start",
) {
  const { AGENTIC_SDLC_PI_PROFILE: directory, AGENTIC_SDLC_PI_MODEL: model } = process.env;
  const hosted = !directory && !model;
  let change = false;
  try {
    while (true) {
      const selected = hosted ? await chooseHosted(project, change) : { profile: directory, model };
      if (!selected) {
        return;
      }
      if (!selected.profile || !selected.model) {
        throw new Error(profileHint);
      }
      const route = await displayedRoute(project, selected.profile, selected.model, hosted);
      const provider = hosted ? "hosted" : "local";
      const mode = chatGPTSelection(selected.model)
        ? "ChatGPT plan | no API key fallback"
        : "API key, paid usage";
      const billing = hosted ? mode : "loopback";
      const prompt = `Confirm ${provider} ${title}\n${safeLabel(route.model)} | ${billing} | up to ${limit} submissions | isolated checkout`;
      const choices = hosted ? [Choice.Cancel, action, Choice.Change] : [Choice.Cancel, action];
      const rows = choices.map((value) => ({ value, label: value }));
      const result = await pickRow(prompt, rows, new Set(choices), "chooses");
      if (result === Choice.Change) {
        change = true;
        continue;
      }
      if (result !== action) {
        return;
      }
      if (localProfile(project, selected.profile) !== route.profile) {
        throw new Error(profileHint);
      }
      return route;
    }
  } catch (error) {
    if (error instanceof Error && error.message === chatGPTHint) {
      throw error;
    }
    throw new Error(hosted ? hostedHint : profileHint);
  }
}
