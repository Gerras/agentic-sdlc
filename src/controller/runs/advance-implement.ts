import { createFixtureImplementer } from "../../adapters/fixture-implementer.js";
import { type ImplementInput, runImplementRoleAdapter } from "../../adapters/implement-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import { AcquireOutcomeKind, type RunRecord, type RunStore } from "../../store/run-store.js";
import type { StageInvocation } from "../workflow/messages.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { sealedImplementInput } from "./implement-input.js";
import { prepareImplementCompletion, verifyImplementCompletion } from "./implement-result.js";
import { digestRecord } from "./manifest-digest.js";
import { bindDeliveryGrants } from "./plan-entry.js";
import { ResumeTransition } from "./resume-transition.js";
import { abandonedRunOwner, localRunOwner } from "./run-writer-lock.js";
import { settleFixtureAttempt } from "./settle-fixture-attempt.js";

/** Under the caller's run lock, verifies history or runs the fixture with a current edit grant. */
export async function advanceImplement(
  store: RunStore,
  run: RunRecord,
  invocation: StageInvocation,
  inputs: Omit<ImplementInput, "source">,
  planBytes: Uint8Array,
  signal?: AbortSignal,
): Promise<ResumeTransition> {
  const saved = await store.findImplement(invocation);
  if (saved !== undefined) {
    await verifyImplementCompletion(run, invocation, saved, planBytes);
    return ResumeTransition.Finished;
  }
  const implementation = await sealedImplementInput(run, inputs);
  if (implementation === undefined) {
    return ResumeTransition.Finished;
  }

  /** Recomputes the grant for the sealed task under the ledger writer lock. */
  const readGrant = (current: RunRecord) => bindDeliveryGrants(current, inputs.plan.tasks);
  const acquired = await store.acquireImplement(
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
        return store.completeImplement(lease, completion, readGrant);
      },
    },
    signal,
  );
}
