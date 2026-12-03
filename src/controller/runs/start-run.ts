import { dirname } from "node:path";
import { intakeStage } from "../../adapters/intake-role.js";
import { RunStore, type StartIdentity } from "../../store/run-store.js";
import { prepareIntake } from "../intake/start.js";
import type { WorkflowDefinition } from "../workflow/definition.js";
import { deliveryWorkflow } from "../workflow/delivery.js";
import { pinDeliveryWorkflow } from "../workflow/restore.js";
import {
  admitStart,
  assertOutsideProject,
  runDatabasePath,
  stateDirectory,
} from "./local-state.js";
import {
  canonicalStartRequest,
  captureStartInputs,
  prospectiveRevision,
  type StartRequest,
} from "./manifest.js";
import { publishReports, reportPath, withReportAdmission } from "./reports.js";
import { runSummary } from "./run-view.js";
import { assertSupportedRunWorkflow, storedIntake } from "./sealed-inputs.js";

async function prepareRun(
  store: RunStore,
  request: StartRequest,
  identity: StartIdentity,
  workflow: WorkflowDefinition,
) {
  const existing = await store.lookupStart(identity);
  if (existing) {
    return existing;
  }
  if (workflow.id !== deliveryWorkflow.id) {
    throw new Error(`Unregistered delivery workflow: ${workflow.id}`);
  }
  if (request.workflow !== undefined && request.workflow !== workflow.id) {
    throw new Error(`Unknown workflow: ${request.workflow}`);
  }
  const pinned = pinDeliveryWorkflow(workflow);

  const { project, specRoot, change, revision } = request;
  if (request.requirement !== undefined) {
    // Original creation inputs also identify the change when a fresh key starts another run.
    await prepareIntake(request, identity.fingerprint, async (preparedRoot) => {
      if (
        revision !== undefined &&
        revision !== (await prospectiveRevision(request, preparedRoot))
      ) {
        throw new Error("Requested revision differs from the base for the new change");
      }
    });
  }

  const { intake, manifest } = await captureStartInputs({ project, specRoot, change }, pinned);
  if (revision !== undefined && revision !== manifest.base.revision) {
    throw new Error("Requested revision differs from the captured base revision");
  }
  return withReportAdmission(store, request, store.databasePath, async () => {
    const { run } = await store.start({
      ...identity,
      project,
      specRoot,
      change,
      intakeJson: JSON.stringify(intake),
      manifestJson: JSON.stringify(manifest),
      initialStage: intakeStage,
    });
    return run;
  });
}

export async function startRun(
  input: StartRequest,
  requestKey: string,
  configuredState?: string,
  workflow: WorkflowDefinition = deliveryWorkflow,
) {
  if (!requestKey.trim()) {
    throw new Error("Supply a nonempty --request-key");
  }
  const { request, fingerprint } = await canonicalStartRequest(input);
  const identity = { requestKey, fingerprint };
  const directory = stateDirectory(configuredState, request.project);
  const store = await RunStore.open(runDatabasePath(directory, request.project));
  try {
    const ledgerDirectory = dirname(store.databasePath);
    assertOutsideProject(ledgerDirectory, request.project);
    const run =
      (await store.lookupStart(identity)) ??
      (await admitStart(ledgerDirectory, () => prepareRun(store, request, identity, workflow)));
    assertSupportedRunWorkflow(run);
    try {
      await publishReports(store, run);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Run ${run.runId} is committed. Could not publish ${reportPath(run)}: ${reason}. Replay the same request after resolving the report destination.`,
        { cause: error },
      );
    }
    return { ...storedIntake(run), ...(await runSummary(store, run)), requestKey };
  } finally {
    await store.close();
  }
}
