import { mkdirSync } from "node:fs";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  availablePlanModels,
  chatGPTHint,
  openAI,
  planCredential,
  planRuntime,
} from "./chatgpt.js";
import { pickRow } from "./cli-picker.js";
import { hiddenInput } from "./cli-prompt.js";
import { safeLabel } from "./progress-activity.js";

const privateDirectoryMode = 0o700;

/** Pi owns authorization, callback, state validation and storage. Leave the browser to the user. */
async function signIn(profile: string, settings: SettingsManager) {
  if (process.env.PI_OAUTH_CALLBACK_HOST && process.env.PI_OAUTH_CALLBACK_HOST !== "127.0.0.1") {
    throw new Error(chatGPTHint);
  }
  mkdirSync(profile, { recursive: true, mode: privateDirectoryMode });
  const runtime = await planRuntime(profile);
  const deviceId = settings.getOrCreateDeviceId();
  await settings.flush();
  if (settings.drainErrors().length > 0) {
    throw new Error(chatGPTHint);
  }
  let cancelled = false;
  try {
    await runtime.login(
      openAI,
      "oauth",
      {
        notify(event) {
          if (event.type === "auth_url") {
            console.error(
              "Open this link yourself to authorize ChatGPT plan usage. Keep the sign-in link private.",
            );
            console.error(event.url);
          }
        },
        async prompt(request) {
          if (request.type !== "manual_code") {
            throw new Error(chatGPTHint);
          }
          const code = await hiddenInput(
            "Waiting for ChatGPT | Paste the final redirect URL only if needed (hidden) | Esc cancels",
            request.signal,
          );
          if (!code) {
            cancelled = !request.signal?.aborted;
            throw new Error(chatGPTHint);
          }
          return code;
        },
      },
      { agentName: "Agentic SDLC", getDeviceId: () => deviceId },
    );
    return true;
  } catch {
    if (cancelled) {
      return false;
    }
    throw new Error(chatGPTHint);
  } finally {
    await runtime.settleCredentialWrites();
  }
}

/** Show only account-visible, qualified models. A denied login cannot switch to a key. */
export async function choosePlanModel(
  profile: string,
  settings: SettingsManager,
  reconnect: boolean,
) {
  try {
    if ((reconnect || !planCredential(profile)) && !(await signIn(profile, settings))) {
      return;
    }
    const visible = await availablePlanModels(profile);
    const rows = Array.from(visible, ([id, name]) => ({
      value: `${openAI}/${id}`,
      label: safeLabel(name),
      description: id,
    }));
    return await pickRow(
      "ChatGPT plan | Select an available model",
      rows,
      new Set(rows.map((row) => row.value)),
      "selects",
    );
  } catch {
    throw new Error(chatGPTHint);
  }
}
