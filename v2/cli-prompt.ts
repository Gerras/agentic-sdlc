import {
  Input,
  isKeyRelease,
  isKeyRepeat,
  matchesKey,
  ProcessTerminal,
  Text,
  TuiMainScreen,
} from "@earendil-works/pi-tui";

/** Owns the native terminal only for an explicit prompt, restoring it on every exit. */
export async function runPrompt<T>(
  ui: TuiMainScreen,
  choice: PromiseWithResolvers<T | undefined>,
  allowPaste = false,
) {
  const cancel = () => choice.resolve(undefined);
  ui.addInputListener((key) => {
    if ((!allowPaste && key.startsWith("\x1b[200~")) || isKeyRelease(key) || isKeyRepeat(key)) {
      return { consume: true };
    }
    if (matchesKey(key, "ctrl+d") || matchesKey(key, "ctrl+c")) {
      cancel();
      return { consume: true };
    }
    return undefined;
  });
  process.stdin.once("end", cancel);
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    ui.start();
    ui.renderNow();
    return await choice.promise;
  } finally {
    process.stdin.off("end", cancel);
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    ui.stop();
  }
}

/** Routes credentials through Pi's native editor without adding the secret input to the rendered tree. */
export async function hiddenInput(label: string, signal?: AbortSignal) {
  const ui = new TuiMainScreen(new ProcessTerminal());
  const input = new Input();
  const pending = Promise.withResolvers<string | undefined>();
  input.onSubmit = (value) => pending.resolve(value.trim());
  input.onEscape = () => pending.resolve(undefined);
  ui.addChild(new Text(label, 0, 0));
  ui.setFocus(input);
  const stop = () => pending.resolve(undefined);
  if (signal?.aborted) {
    return;
  }
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await runPrompt(ui, pending, true);
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
