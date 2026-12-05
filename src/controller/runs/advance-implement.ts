import { createFixtureImplementer } from "../../adapters/fixture-implementer.js";
import { type ImplementInput, runImplementRoleAdapter } from "../../adapters/implement-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import type { FixtureCheckTarget } from "../../runner/fixture-check.js";
import { AcquireOutcomeKind, type RunRecord, type RunStore } from "../../store/run-store.js";
import type { StageInvocation } from "../workflow/messages.js";
import { advanceVerify } from "./advance-verify.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { sealedImplementInput, selectFixtureTask } from "./implement-input.js";
import { prepareImplementCompletion, verifyImplementCompletion } from "./implement-result.js";
import { digestRecord } from "./manifest-digest.js";
import { ResumeTransition } from "./resume-transition.js";
import { bindFixtureGrant } from "./run-policy.js";
import { abandonedRunOwner, localRunOwner } from "./run-writer-lock.js";
import { settleFixtureAttempt } from "./settle-fixture-attempt.js";

/** Restores Implement and advances Verify when queued, or commits a fresh fixture candidate. */
export async function advanceImplement(
  store: RunStore,
  run: RunRecord,
  invocation: StageInvocation,
  inputs: Omit<ImplementInput, "source">,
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
    return advanceVerify(store, run, { saved, edit, task, planBytes }, signal, check);
  }
  const qualified = await sealedImplementInput(run, inputs);
  if (qualified === undefined) {
    return ResumeTransition.Finished;
  }
  const { implementation, task } = qualified;

  /** Recomputes the grant for the sealed task under the ledger writer lock. */
  const readGrant = (current: RunRecord) => bindFixtureGrant(current, task);
  const acquired = await store.stages.acquireDeliverySuccessor(
    invocation,
    localRunOwner(),
    abandonedRunOwner(run.lease),
    readGrant,
    maxFixtureFailures,
  );
  if (acquired.kind !== AcquireOutcomeKind.Acquired) {
    return acquired.kind;
  }
  const { lease } = acquired;
  return settleFixtureAttempt(
    store,
    lease,
    {
      /** Runs the in-memory adapter and validates the candidate and graph handoff. */
      async invoke() {
        const result = await runImplementRoleAdapter(
          createFixtureImplementer(),
          {
            runId: run.runId,
            attemptId: lease.attemptId,
            generation: lease.generation,
            inputDigest: digestRecord(implementation),
            implementation,
          },
          signal,
        );
        if (result.kind !== RoleOutcomeKind.Succeeded) {
          return result;
        }
        const completion = await prepareImplementCompletion(
          run,
          invocation,
          implementation.source,
          result.edit,
          planBytes,
        );
        return { kind: result.kind, completion };
      },
      /** Accepts the candidate and queues Verify in the same fenced transaction. */
      accept(completion) {
        return store.stages.completeDeliverySuccessor(lease, completion, readGrant);
      },
    },
    signal,
  );
}
