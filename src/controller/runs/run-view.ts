import { IntentStatus, type RunRecord, type RunStore } from "../../store/run-store.js";
import { reportPath } from "./reports.js";
import { runPolicyStatus } from "./run-policy.js";
import { verifiedManifest } from "./sealed-inputs.js";

export async function runSummary(store: RunStore, run: RunRecord) {
  const inputs = verifiedManifest(run);
  const deliveryEntry =
    run.intent.status === IntentStatus.succeeded
      ? await store.findEntryDispatch(run.runId, run.intent.invocationId)
      : undefined;

  return {
    runId: run.runId,
    reportPath: reportPath(run),
    invocationId: run.intent.invocationId,
    dispatchStatus: run.intent.status,
    manifestDigest: inputs.manifestDigest,
    baseRevision: inputs.baseRevision,
    policy: runPolicyStatus(run, inputs),
    ...(deliveryEntry === undefined ? {} : { deliveryEntry }),
  };
}
