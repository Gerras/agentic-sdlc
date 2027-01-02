import { isKeyRelease, isKeyRepeat, matchesKey, type TuiMainScreen } from "@earendil-works/pi-tui";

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
