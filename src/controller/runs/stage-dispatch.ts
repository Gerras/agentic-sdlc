import type { RunRecord } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import { BindingSourceKind } from "../workflow/definition.js";
import { DeliveryArtifactType, DeliveryPort } from "../workflow/delivery.js";
import { prepareWorkflowDispatch } from "../workflow/dispatch.js";
import type {
  DispatchAttemptIdentity,
  DispatchReader,
  DispatchRunState,
} from "../workflow/dispatch-state.js";
import { restoreDeliveryWorkflow } from "../workflow/restore.js";
import { digestBytes } from "./manifest-digest.js";
import { verifiedManifest } from "./sealed-inputs.js";

/** The scheduler owns the active selection. The run ledger owns its graph and scope. */
export async function prepareRunStage(
  run: RunRecord,
  active: DispatchRunState["active"],
  requested: DispatchAttemptIdentity,
  reader: DispatchReader,
) {
  const { manifest, baseRevision } = verifiedManifest(run);
  if (active.runId !== run.runId) {
    throw new Error("The active dispatch does not belong to this sealed run");
  }
  if (
    !isRecord(manifest.base) ||
    typeof manifest.base.digest !== "string" ||
    typeof manifest.planningDigest !== "string"
  ) {
    throw new Error("Delivery dispatch requires sealed requirements and base digests");
  }
  const { target } = manifest;
  if (
    !isRecord(target) ||
    target.project !== run.project ||
    target.specRoot !== run.specRoot ||
    target.change !== run.change
  ) {
    throw new Error("The sealed delivery manifest does not match the run's project and change");
  }
  const scope = {
    project: run.project,
    specRoot: run.specRoot,
    change: run.change,
    requirementsRevision: manifest.planningDigest,
    baseRevision,
    baseDigest: manifest.base.digest,
  };
  const workflow = restoreDeliveryWorkflow(manifest.workflow);
  if (
    !Array.isArray(manifest.scenarios) ||
    !manifest.scenarios.every(
      (scenario: unknown) =>
        isRecord(scenario) && typeof scenario.id === "string" && typeof scenario.text === "string",
    )
  ) {
    throw new Error("Invalid requirements in the sealed run manifest");
  }
  const bytes = Buffer.from(JSON.stringify({ scenarios: manifest.scenarios }));
  const requirements = {
    bytes,
    scope,
    ref: { type: DeliveryArtifactType.Requirements, digest: digestBytes(bytes) },
  };
  return prepareWorkflowDispatch(
    requested,
    { active, scope, workflow },
    {
      readArtifact(address) {
        if (
          address.kind === BindingSourceKind.RunInput &&
          address.port === DeliveryPort.Requirements &&
          address.runId === run.runId
        ) {
          return Promise.resolve(requirements);
        }
        return reader.readArtifact(address);
      },
      readAcceptedAttempt: (runId, attemptId) => reader.readAcceptedAttempt(runId, attemptId),
      readImport: (runId, entryId, port) => reader.readImport(runId, entryId, port),
    },
  );
}
