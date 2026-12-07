import { createFixtureImplementer } from "../../adapters/fixture-implementer.js";
import { type ImplementInput, runImplementRoleAdapter } from "../../adapters/implement-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import { AcquireOutcomeKind, type RunRecord, type RunStore } from "../../store/run-store.js";
import type { ReadyIntakeTask } from "../intake/tasks.js";
import { PolicyStage } from "../policy/routing.js";
import type { StageInvocation } from "../workflow/messages.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { prepareImplementCompletion } from "./implement-result.js";
import { digestRecord } from "./manifest-digest.js";
import type { ResumeTransition } from "./resume-transition.js";
import { bindFixtureGrant } from "./run-policy.js";
import { abandonedRunOwner, localRunOwner } from "./run-writer-lock.js";
import { settleFixtureAttempt } from "./settle-fixture-attempt.js";

/** Holds the worker inputs and original Git source needed to seal its replacement. */
type QueuedImplementation = {
  readonly task: ReadyIntakeTask;
  readonly implementation: ImplementInput;
  readonly baseSource: string;
  readonly planBytes: Uint8Array;
};

/** Claims and runs an implementation attempt, committing its candidate and Verify together. */
export async function runQueuedImplement(
  store: RunStore,
  run: RunRecord,
  invocation: StageInvocation,
  { task, implementation, baseSource, planBytes }: QueuedImplementation,
  signal?: AbortSignal,
): Promise<ResumeTransition> {
  const requiredStage =
    implementation.feedback === undefined ? PolicyStage.Implement : PolicyStage.Review;
  /** Recomputes the grant for the sealed task under the ledger writer lock. */
  const readGrant = (current: RunRecord) => bindFixtureGrant(current, task, requiredStage);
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
          baseSource,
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
