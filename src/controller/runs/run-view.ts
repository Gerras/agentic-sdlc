import { IntentStatus, type RunRecord, type RunStore } from "../../store/run-store.js";
import { DeliveryOutcome } from "../workflow/delivery-contracts.js";
import { readAcceptance } from "./acceptance-artifact.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { acceptancePatchPath, reportPath } from "./reports.js";
import { runPolicyStatus } from "./run-policy.js";
import { verifiedManifest } from "./sealed-inputs.js";

/** Reports previously observed failures and the budget left on a pending fixture attempt. */
function retrySummary(
  failures: readonly { generation: number; status: string }[],
  completed: boolean,
  blocker: string,
) {
  if (failures.length === 0) {
    return undefined;
  }
  return {
    failures,
    ...(completed ? {} : { attemptsRemaining: maxFixtureFailures - failures.length }),
    ...(failures.length >= maxFixtureFailures ? { blocker } : {}),
  };
}

/** Projects the run's sealed inputs and committed delivery receipts for CLI readers. */
export async function runSummary(store: RunStore, run: RunRecord) {
  const inputs = verifiedManifest(run);
  const deliveryEntry =
    run.intent.status === IntentStatus.succeeded
      ? await store.findEntryDispatch(run.runId, run.intent.invocationId)
      : undefined;
  const { completion: plan, failures } =
    deliveryEntry === undefined
      ? { completion: undefined, failures: [] }
      : await store.stages.readDeliveryStageHistory(deliveryEntry.invocation);
  const implementHistory =
    plan === undefined ? undefined : await store.stages.readDeliveryStageHistory(plan.successor);
  const implementation = implementHistory?.completion;
  const verifyHistory =
    implementation === undefined
      ? undefined
      : await store.stages.readDeliveryStageHistory(implementation.successor);
  const verification = verifyHistory?.completion;
  const reviewHistory =
    verification === undefined
      ? undefined
      : await store.stages.readDeliveryStageHistory(verification.successor);
  const review = reviewHistory?.completion;
  const repairHistory =
    review?.result.outcome !== DeliveryOutcome.ChangesRequested
      ? undefined
      : await store.stages.readDeliveryStageHistory(review.successor);
  const repair = repairHistory?.completion;
  const repairVerifyHistory =
    repair === undefined
      ? undefined
      : await store.stages.readDeliveryStageHistory(repair.successor);
  const repairVerification = repairVerifyHistory?.completion;
  const repairReviewHistory =
    repairVerification === undefined
      ? undefined
      : await store.stages.readDeliveryStageHistory(repairVerification.successor);
  const repairReview = repairReviewHistory?.completion;
  const terminal = await store.stages.findAcceptance(run.runId);
  const deliveryAcceptance = terminal === undefined ? undefined : readAcceptance(run, terminal);
  const planRetry = retrySummary(failures, plan !== undefined, "Planner retry limit reached");
  const implementationRetry = retrySummary(
    implementHistory?.failures ?? [],
    implementation !== undefined,
    "Implementer retry limit reached",
  );
  const verifyRetry = retrySummary(
    verifyHistory?.failures ?? [],
    verification !== undefined,
    "Verify check retry limit reached",
  );
  const reviewRetry = retrySummary(
    reviewHistory?.failures ?? [],
    review !== undefined,
    "Reviewer retry limit reached",
  );
  const repairRetry = retrySummary(
    repairHistory?.failures ?? [],
    repair !== undefined,
    "Repair retry limit reached",
  );
  const repairVerifyRetry = retrySummary(
    repairVerifyHistory?.failures ?? [],
    repairVerification !== undefined,
    "Repaired candidate Verify check retry limit reached",
  );
  const repairReviewRetry = retrySummary(
    repairReviewHistory?.failures ?? [],
    repairReview !== undefined,
    "Repaired candidate reviewer retry limit reached",
  );

  return {
    runId: run.runId,
    reportPath: reportPath(run),
    invocationId: run.intent.invocationId,
    dispatchStatus: run.intent.status,
    manifestDigest: inputs.manifestDigest,
    baseRevision: inputs.baseRevision,
    policy: runPolicyStatus(run, inputs),
    ...(deliveryEntry === undefined ? {} : { deliveryEntry }),
    ...(plan === undefined
      ? {}
      : { deliveryPlan: { result: plan.result, successor: plan.successor } }),
    ...(implementation === undefined
      ? {}
      : {
          deliveryImplementation: {
            result: implementation.result,
            successor: implementation.successor,
          },
        }),
    ...(planRetry === undefined ? {} : { planRetry }),
    ...(implementationRetry === undefined ? {} : { implementationRetry }),
    ...(verification === undefined
      ? {}
      : {
          deliveryVerification: { result: verification.result, successor: verification.successor },
        }),
    ...(verifyRetry === undefined ? {} : { verifyRetry }),
    ...(review === undefined
      ? {}
      : {
          deliveryReview: {
            result: review.result,
            successor: review.successor,
            repairTraversals: reviewHistory?.repairTraversals,
          },
        }),
    ...(reviewRetry === undefined ? {} : { reviewRetry }),
    ...(repair === undefined
      ? {}
      : { deliveryRepair: { result: repair.result, successor: repair.successor } }),
    ...(repairRetry === undefined ? {} : { repairRetry }),
    ...(repairVerification === undefined
      ? {}
      : {
          deliveryRepairVerification: {
            result: repairVerification.result,
            successor: repairVerification.successor,
          },
        }),
    ...(repairVerifyRetry === undefined ? {} : { repairVerifyRetry }),
    ...(repairReview === undefined
      ? {}
      : {
          deliveryRepairReview: { result: repairReview.result, successor: repairReview.successor },
        }),
    ...(repairReviewRetry === undefined ? {} : { repairReviewRetry }),
    ...(deliveryAcceptance === undefined
      ? {}
      : {
          deliveryAcceptance: {
            result: deliveryAcceptance.result,
            ...deliveryAcceptance.summary,
            patchPath: acceptancePatchPath(run),
          },
        }),
  };
}
