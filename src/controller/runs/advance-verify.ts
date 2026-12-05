import { dirname } from "node:path";
import { fixtureExportCandidate } from "../../adapters/fixture-implementer.js";
import type { ImplementEdit } from "../../adapters/implement-role.js";
import type { PlanArtifact } from "../../adapters/plan-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import { QualificationError } from "../../runner/docker-check-command.js";
import { runFixtureCheck } from "../../runner/docker-fixture-check.js";
import { type FixtureCheckTarget, fixtureCheckId } from "../../runner/fixture-check.js";
import {
  AcquireOutcomeKind,
  type RunRecord,
  type RunStore,
  type StageCompletion,
} from "../../store/run-store.js";
import type { ReadyIntakeTask } from "../intake/tasks.js";
import { advanceReview } from "./advance-review.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { digestRecord } from "./manifest-digest.js";
import { ResumeTransition } from "./resume-transition.js";
import { bindFixtureGrant } from "./run-policy.js";
import { abandonedRunOwner, localRunOwner } from "./run-writer-lock.js";
import { settleFixtureAttempt } from "./settle-fixture-attempt.js";
import { prepareVerifyCompletion, verifyCheckCompletion } from "./verify-result.js";

/** Supplies Verify with the accepted candidate, its fixture task and the validated Plan bytes. */
type VerifyInput = {
  readonly saved: StageCompletion;
  readonly edit: ImplementEdit;
  readonly task: ReadyIntakeTask;
  readonly plan: PlanArtifact;
  readonly planBytes: Uint8Array;
};

/** Advances a queued fixture check, or restores its receipt and advances Review. */
export async function advanceVerify(
  store: RunStore,
  run: RunRecord,
  { saved, edit, task, plan, planBytes }: VerifyInput,
  signal?: AbortSignal,
  target?: FixtureCheckTarget,
): Promise<ResumeTransition> {
  const invocation = saved.successor;
  const { artifactBytes: candidateBytes } = saved;
  const { completion: accepted } = await store.stages.readDeliveryStageHistory(invocation);
  if (accepted !== undefined) {
    await verifyCheckCompletion(run, invocation, accepted, planBytes, candidateBytes);
    return advanceReview(
      store,
      run,
      {
        invocation: accepted.successor,
        edit,
        task,
        plan,
        artifacts: { planBytes, candidateBytes, checkBytes: accepted.artifactBytes },
      },
      signal,
    );
  }
  if (target === undefined) {
    return ResumeTransition.Finished;
  }
  if (
    edit.contents !== fixtureExportCandidate ||
    task.checks.length !== 1 ||
    task.checks[0] !== fixtureCheckId
  ) {
    return ResumeTransition.Blocked;
  }
  /** Takes the current policy snapshot for both claim and commit. */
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
      /** Executes the read-only fixture check and prepares evidence only on an observed pass. */
      async invoke() {
        const startedAt = new Date().toISOString();
        const key = digestRecord({
          runId: run.runId,
          attemptId: invocation.attemptId,
        }).slice("sha256:".length);
        const staging = { directory: dirname(store.databasePath), key, ledgerId: store.ledgerId };
        const passed = await runFixtureCheck(target, staging, edit.contents, signal).catch(
          (error: unknown) => {
            if (error instanceof QualificationError) {
              throw error;
            }
            throw new QualificationError("Verify could not start or reconcile its Docker check");
          },
        );
        if (!passed) {
          return { kind: RoleOutcomeKind.Failed };
        }
        const completion = await prepareVerifyCompletion(
          run,
          invocation,
          planBytes,
          candidateBytes,
          {
            policyDigest: lease.grantDigest,
            startedAt,
            finishedAt: new Date().toISOString(),
          },
        );
        return { kind: RoleOutcomeKind.Succeeded, completion };
      },
      /** Commits the check evidence and Review invocation while the observed grant remains current. */
      accept(completion) {
        return store.stages.completeDeliverySuccessor(lease, completion, readGrant);
      },
    },
    signal,
  );
}
