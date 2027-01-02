import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Input, ProcessTerminal, Text, TuiMainScreen } from "@earendil-works/pi-tui";
import { pickRow } from "./cli-picker.js";
import { runPrompt } from "./cli-prompt.js";
import {
  type HostedModel,
  hostedChoice,
  hostedHint,
  hostedKey,
  hostedModels,
  hostedProfile,
  validKey,
} from "./hosted-provider.js";
import { outside } from "./start-inputs.js";

/** Routes keys through Pi's native editor without adding the secret input to the rendered tree. */
async function hiddenKey(choice: HostedModel) {
  const ui = new TuiMainScreen(new ProcessTerminal());
  const input = new Input();
  const pending = Promise.withResolvers<string | undefined>();
  input.onSubmit = (value) => pending.resolve(value.trim());
  input.onEscape = () => pending.resolve(undefined);
  ui.addChild(
    new Text(
      `API key for ${choice.provider} (hidden) | Paste and press Enter to save in your private Pi profile | Esc cancels`,
      0,
      0,
    ),
  );
  ui.setFocus(input);
  return runPrompt(ui, pending, true);
}

/** Delegates provider login and storage to Pi, accepting only an explicit literal key. */
async function login(choice: HostedModel) {
  const key = await hiddenKey(choice);
  if (!key) {
    return false;
  }
  if (!validKey(choice, key)) {
    throw new Error(hostedHint);
  }
  const profile = hostedProfile();
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const runtime = await ModelRuntime.create({
    authPath: join(profile, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  try {
    await runtime.login(choice.provider, "api_key", {
      async prompt(prompt) {
        if (prompt.type !== "secret") {
          throw new Error(hostedHint);
        }
        return key;
      },
      notify() {},
    });
  } finally {
    await runtime.settleCredentialWrites();
  }
  if (hostedKey(choice) !== key) {
    throw new Error(hostedHint);
  }
  return true;
}

/** Reuses the operator's saved model. No repository settings are loaded or trusted. */
export async function chooseHosted(project: string, change = false) {
  const profile = hostedProfile();
  if (!outside(project, profile)) {
    throw new Error(hostedHint);
  }
  const settings = SettingsManager.create(profile, profile, { projectTrusted: false });
  const saved = `${settings.getDefaultProvider()}/${settings.getDefaultModel()}`;
  const available = hostedModels.map(({ provider, id }) => ({
    value: `${provider}/${id}`,
    label: `${provider}/${id}`,
    description: "API key | paid usage",
  }));
  const model =
    change || !hostedChoice(saved)
      ? await pickRow(
          "Choose a Pi model | remembered across projects",
          available,
          new Set(available.map((item) => item.value)),
          "selects",
        )
      : saved;
  if (!model) {
    return;
  }
  const choice = hostedChoice(model);
  if (!choice || !("prefix" in choice) || settings.drainErrors().length > 0) {
    throw new Error(hostedHint);
  }
  if ((!hostedKey(choice) || (change && model === saved)) && !(await login(choice))) {
    return;
  }
  if (model !== saved) {
    settings.setDefaultModelAndProvider(choice.provider, choice.id);
    await settings.flush();
    if (settings.drainErrors().length > 0) {
      throw new Error(hostedHint);
    }
  }
  return { model, profile };
}
