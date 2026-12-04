import { IntentStatus, type RunRecord, type RunStore } from "../../store/run-store.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { reportPath } from "./reports.js";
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
  const { plan, failures } =
    deliveryEntry === undefined
      ? { plan: undefined, failures: [] }
      : await store.readPlanHistory(deliveryEntry.invocation);
  const implementHistory =
    plan === undefined ? undefined : await store.readImplementHistory(plan.successor);
  const implementation = implementHistory?.implementation;
  const planRetry = retrySummary(failures, plan !== undefined, "Planner retry limit reached");
  const implementationRetry = retrySummary(
    implementHistory?.failures ?? [],
    implementation !== undefined,
    "Implementer retry limit reached",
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
  };
}
