import { type Context, createContextKey } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";

/** Optional observer of the validated native run, carried only in the caller's context. */
export interface RunObserver {
  quietDiagnostics: boolean;
  watch?: (harness: Harness, id: ConversationId, context: Context) => Promise<void>;
}

export const runObserverKey = createContextKey<RunObserver>("sdlc.run-observer");

/** Offers the authenticated run to a caller's optional watch without changing workflow decisions. */
export async function observeRun(harness: Harness, id: ConversationId, context: Context) {
  try {
    await context.value(runObserverKey)?.watch?.(harness, id, context);
  } catch {
    // An observer cannot prevent the original run from advancing.
  }
}
