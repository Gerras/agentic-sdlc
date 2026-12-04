import type { RunRecord } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import type { EffectiveScenario } from "../intake/scenarios.js";
import { BindingSourceKind } from "../workflow/definition.js";
import { DeliveryArtifactType, DeliveryPort } from "../workflow/delivery.js";
import { prepareWorkflowDispatch } from "../workflow/dispatch.js";
import {
  type DispatchAttemptIdentity,
  type DispatchReader,
  type DispatchRunState,
  DispatchSelectionKind,
} from "../workflow/dispatch-state.js";
import { restoreDeliveryWorkflow } from "../workflow/restore.js";
import { digestBytes } from "./manifest-digest.js";
import { verifiedManifest } from "./sealed-inputs.js";

function isEffectiveScenario(value: unknown): value is EffectiveScenario {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.capability === "string" &&
    typeof value.requirement === "string" &&
    typeof value.requirementText === "string" &&
    typeof value.scenario === "string" &&
    typeof value.text === "string"
  );
}

export function readRunStageInputs(run: RunRecord) {
  const { manifest, baseRevision } = verifiedManifest(run);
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
  const { scenarios } = manifest;
  if (!Array.isArray(scenarios) || !scenarios.every(isEffectiveScenario)) {
    throw new Error("Invalid requirements in the sealed run manifest");
  }
  const bytes = Buffer.from(JSON.stringify({ scenarios }));
  const requirements = {
    bytes,
    scope,
    ref: { type: DeliveryArtifactType.Requirements, digest: digestBytes(bytes) },
  };
  return { runId: run.runId, scope, workflow, requirements, scenarios };
}

function prepareSealedRunStage(
  { runId, scope, workflow, requirements }: ReturnType<typeof readRunStageInputs>,
  active: DispatchRunState["active"],
  requested: DispatchAttemptIdentity,
  reader: DispatchReader,
) {
  if (active.runId !== runId) {
    throw new Error("The active dispatch does not belong to this sealed run");
  }
  return prepareWorkflowDispatch(
    requested,
    { active, scope, workflow },
    {
      readArtifact(address) {
        if (
          address.kind === BindingSourceKind.RunInput &&
          address.port === DeliveryPort.Requirements &&
          address.runId === runId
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

/** The scheduler owns the active selection. The run ledger owns its graph and scope. */
export async function prepareRunStage(
  run: RunRecord,
  active: DispatchRunState["active"],
  requested: DispatchAttemptIdentity,
  reader: DispatchReader,
) {
  return prepareSealedRunStage(readRunStageInputs(run), active, requested, reader);
}

export async function prepareRunEntry(
  run: RunRecord,
  entryId: string,
  attemptId: string,
  reader: DispatchReader,
) {
  const inputs = readRunStageInputs(run);
  const entry = inputs.workflow.graph.entries.find(({ id }) => id === entryId);
  if (entry === undefined) {
    throw new Error(`The sealed delivery workflow has no entry "${entryId}"`);
  }
  const identity = { runId: run.runId, nodeId: entry.to, attemptId };
  return prepareSealedRunStage(
    inputs,
    { ...identity, selection: { kind: DispatchSelectionKind.Entry, entryId } },
    identity,
    reader,
  );
}
