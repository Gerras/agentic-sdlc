import { fixtureExportBase } from "../../adapters/fixture-implementer.js";
import { createFixtureReviewer } from "../../adapters/fixture-reviewer.js";
import type { ImplementEdit } from "../../adapters/implement-role.js";
import type { PlanArtifact } from "../../adapters/plan-role.js";
import { runReviewRoleAdapter } from "../../adapters/review-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import {
  AcquireOutcomeKind,
  type RunRecord,
  type RunStore,
  type StageCompletion,
} from "../../store/run-store.js";
import type { ReadyIntakeTask } from "../intake/tasks.js";
import { PolicyStage } from "../policy/routing.js";
import { DeliveryOutcome } from "../workflow/delivery-contracts.js";
import type { StageInvocation } from "../workflow/messages.js";
import { advanceAccept } from "./advance-accept.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { verifyImplementCompletion } from "./implement-result.js";
import { digestRecord } from "./manifest-digest.js";
import { ResumeTransition } from "./resume-transition.js";
import { prepareReviewApproval, verifyReviewApproval } from "./review-approval.js";
import {
  prepareReviewCompletion,
  type ReviewArtifacts,
  sealedReviewInput,
  verifyReviewCompletion,
} from "./review-result.js";
import { bindFixtureGrant } from "./run-policy.js";
import { runQueuedImplement } from "./run-queued-implement.js";
import { abandonedRunOwner, localRunOwner } from "./run-writer-lock.js";
import { settleFixtureAttempt } from "./settle-fixture-attempt.js";

/** Supplies the accepted inputs and their task scope after Verify's receipt passes validation. */
type QueuedReview = {
  readonly invocation: StageInvocation;
  readonly edit: ImplementEdit;
  readonly task: ReadyIntakeTask;
  readonly plan: PlanArtifact;
  readonly artifacts: ReviewArtifacts;
  readonly repaired: boolean;
};

/** Supplies the restored repair candidate to its own Verify attempt. */
type RepairedCandidate = { readonly saved: StageCompletion; readonly edit: ImplementEdit };

/** Advances Review's pending Accept or repair, or restores a repaired candidate for fresh Verify. */
export async function advanceReview(
  store: RunStore,
  run: RunRecord,
  { invocation, edit, task, plan, artifacts, repaired }: QueuedReview,
  signal?: AbortSignal,
): Promise<ResumeTransition | RepairedCandidate> {
  const review = sealedReviewInput(run, invocation, edit, artifacts, repaired);
  const { completion: accepted } = await store.stages.readDeliveryStageHistory(invocation);
  if (accepted !== undefined) {
    if (accepted.result.outcome === DeliveryOutcome.Approved) {
      await verifyReviewApproval(run, invocation, accepted, review, artifacts);
      return advanceAccept(
        store,
        run,
        { review: accepted, edit, task, checkBytes: artifacts.checkBytes, repaired },
        signal,
      );
    }
    const feedback = await verifyReviewCompletion(run, invocation, accepted, review, artifacts);
    const repair = accepted.successor;
    const { planBytes } = artifacts;
    const { completion } = await store.stages.readDeliveryStageHistory(repair);
    if (completion !== undefined) {
      return {
        saved: completion,
        edit: await verifyImplementCompletion(run, repair, completion, planBytes),
      };
    }
    return runQueuedImplement(
      store,
      run,
      repair,
      {
        implementation: { plan, scenarios: review.scenarios, source: edit.contents, feedback },
        baseSource: fixtureExportBase,
        planBytes,
        task,
      },
      signal,
    );
  }

  /** Reads the current task grant for both admission and acceptance. */
  const readGrant = (current: RunRecord) => bindFixtureGrant(current, task, PolicyStage.Review);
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
      /** Runs the reviewer on the sealed inputs and prepares the selected successor. */
      async invoke() {
        const result = await runReviewRoleAdapter(
          createFixtureReviewer(),
          {
            runId: run.runId,
            attemptId: lease.attemptId,
            generation: lease.generation,
            inputDigest: digestRecord(review),
            review,
          },
          signal,
        );
        if (result.kind !== RoleOutcomeKind.Succeeded) {
          return result;
        }
        if (result.output.outcome === DeliveryOutcome.Blocked) {
          return { kind: ResumeTransition.Blocked };
        }
        const completion =
          result.output.outcome === DeliveryOutcome.Approved
            ? await prepareReviewApproval(run, invocation, review, result.output, artifacts)
            : await prepareReviewCompletion(run, invocation, review, result.output, artifacts);
        return { kind: result.kind, completion };
      },
      /** Commits the assessment and its successor while the claimed Review grant still applies. */
      accept(completion) {
        return store.stages.completeDeliverySuccessor(lease, completion, readGrant);
      },
    },
    signal,
  );
}
