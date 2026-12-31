import { type Context, createContextKey } from "@earendil-works/chord/context";
import type { ConversationId, Harness, TaskRecord } from "@earendil-works/pi-durable";
import { DeliveryTaskKind, deliveryTaskVersion } from "./durable-contract.js";
import type { RunState } from "./workflow-state.js";

/** Native wall-clock boundaries include waits and survive a fresh owner. */
export type TaskTiming = Pick<TaskRecord<unknown, unknown, unknown>, "startedAt" | "endedAt">;

/** Optional observer of the validated native run, carried only in the caller's context. */
export interface RunObserver {
  quietDiagnostics: boolean;
  timing?: (task: TaskTiming) => void;
  watch?: (harness: Harness, id: ConversationId, context: Context) => Promise<void>;
}

export const runObserverKey = createContextKey<RunObserver>("sdlc.run-observer");

/** Reads the authoritative task before making an owner decision and offers its timestamps to the view. */
export async function deliveryTask(harness: Harness, state: RunState, context: Context) {
  if (!state.workflowTask) {
    throw new Error("Missing Durable delivery task");
  }
  const task = await harness.getTask(state.workflowTask, context);
  if (!task) {
    throw new Error("Missing native delivery task record");
  }
  if (task.kind !== DeliveryTaskKind || task.owner !== undefined) {
    throw new Error("Invalid native delivery task identity");
  }
  if (task.version !== deliveryTaskVersion) {
    throw new Error("Unsupported delivery workflow version");
  }
  try {
    context.value(runObserverKey)?.timing?.(task);
  } catch {
    // Presentation cannot affect the owner or change the committed task.
  }
  return task;
}

/** Offers the authenticated run to a caller's optional watch without changing workflow decisions. */
export async function observeRun(harness: Harness, id: ConversationId, context: Context) {
  try {
    await context.value(runObserverKey)?.watch?.(harness, id, context);
  } catch {
    // An observer cannot prevent the original run from advancing.
  }
}
