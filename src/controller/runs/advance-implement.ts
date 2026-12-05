import type { ImplementInput } from "../../adapters/implement-role.js";
import type { FixtureCheckTarget } from "../../runner/fixture-check.js";
import type { RunRecord, RunStore } from "../../store/run-store.js";
import type { StageInvocation } from "../workflow/messages.js";
import { advanceVerify } from "./advance-verify.js";
import { sealedImplementInput, selectFixtureTask } from "./implement-input.js";
import { verifyImplementCompletion } from "./implement-result.js";
import { ResumeTransition } from "./resume-transition.js";
import { runQueuedImplement } from "./run-queued-implement.js";

/** Restores Implement and advances Verify when queued, or commits a fresh fixture candidate. */
export async function advanceImplement(
  store: RunStore,
  run: RunRecord,
  invocation: StageInvocation,
  inputs: Omit<ImplementInput, "source" | "feedback">,
  planBytes: Uint8Array,
  signal?: AbortSignal,
  check?: FixtureCheckTarget,
): Promise<ResumeTransition> {
  const { completion: saved } = await store.stages.readDeliveryStageHistory(invocation);
  if (saved !== undefined) {
    const edit = await verifyImplementCompletion(run, invocation, saved, planBytes);
    const task = selectFixtureTask(run, inputs);
    if (task === undefined) {
      throw new Error("Stored candidate has no matching sealed fixture task");
    }
    return advanceVerify(
      store,
      run,
      { saved, edit, task, plan: inputs.plan, planBytes },
      signal,
      check,
    );
  }
  const qualified = await sealedImplementInput(run, inputs);
  if (qualified === undefined) {
    return ResumeTransition.Finished;
  }
  const { implementation, task } = qualified;
  return runQueuedImplement(
    store,
    run,
    invocation,
    { implementation, task, baseSource: implementation.source, planBytes },
    signal,
  );
}
