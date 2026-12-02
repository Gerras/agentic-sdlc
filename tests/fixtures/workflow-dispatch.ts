import { digestBytes } from "../../src/controller/runs/manifest-digest.js";
import { BindingSourceKind } from "../../src/controller/workflow/definition.js";
import {
  DeliveryArtifactType,
  DeliveryPort,
  deliveryStageVersion,
  deliveryWorkflow,
} from "../../src/controller/workflow/delivery.js";
import {
  type AcceptedDispatchAttempt,
  type DispatchArtifact,
  type DispatchArtifactAddress,
  DispatchEvidenceKind,
  type DispatchReader,
  type DispatchRunState,
  type DispatchScope,
} from "../../src/controller/workflow/dispatch-state.js";
import {
  type ArtifactRef,
  type PortRefs,
  StageMessageKind,
  stageMessageVersion,
} from "../../src/controller/workflow/messages.js";
import { validateWorkflow } from "../../src/controller/workflow/validate.js";

export const dispatchRunId = "be54cc91-b1d9-4cd4-9ccf-3484b422ba0d";
export const importedRunId = "eb54cc91-b1d9-4cd4-9ccf-3484b422ba0d";
export const missingValue = "export#Missing%20value";
export const storedZero = "export#Stored%20zero";

type ImportSource = Awaited<ReturnType<DispatchReader["readImport"]>>;

export function addressKey(address: DispatchArtifactAddress): string {
  if (address.kind === DispatchEvidenceKind.Review) {
    return JSON.stringify([address.kind, address.runId, address.attemptId, address.evidenceId]);
  }
  return JSON.stringify([
    address.kind,
    address.runId,
    "attemptId" in address ? address.attemptId : null,
    address.port,
  ]);
}

export function dispatchFixture() {
  const scope: DispatchScope = {
    project: "/fixture/project",
    specRoot: "/fixture/project/openspec",
    change: "export-zero-blank",
    requirementsRevision: "approved-requirements",
    baseRevision: "source-base",
    baseDigest: "sealed-source",
  };
  const workflow = validateWorkflow(deliveryWorkflow);
  const artifacts = new Map<string, DispatchArtifact>();
  const accepted = new Map<string, AcceptedDispatchAttempt>();
  const imports = new Map<string, ImportSource>();
  const lookups: string[] = [];
  const reader: DispatchReader = {
    readAcceptedAttempt: async (runId, attemptId) => {
      const key = `${runId}:${attemptId}`;
      lookups.push(key);
      return accepted.get(key);
    },
    readArtifact: async (address) => artifacts.get(addressKey(address)),
    readImport: async (runId, entry, port) => imports.get(`${runId}:${entry}:${port}`),
  };
  function put(
    address: DispatchArtifactAddress,
    type: string,
    payload: object,
    artifactScope = scope,
  ): ArtifactRef {
    const bytes = Buffer.from(JSON.stringify(payload));
    const ref = { type, digest: digestBytes(bytes) };
    artifacts.set(addressKey(address), { ref, bytes, scope: artifactScope });
    return ref;
  }
  const requirementsAddress = {
    kind: BindingSourceKind.RunInput,
    runId: dispatchRunId,
    port: DeliveryPort.Requirements,
  } as const;
  const requirements = put(requirementsAddress, DeliveryArtifactType.Requirements, {
    scenarios: [{ id: storedZero }, { id: missingValue }],
  });
  function commit(
    nodeId: string,
    attemptId: string,
    inputs: PortRefs,
    outcome: string,
    outputs: PortRefs,
    runId = dispatchRunId,
    attemptScope = scope,
    producingWorkflow = workflow,
  ) {
    const identity = { version: stageMessageVersion, runId, nodeId, attemptId };
    const attempt = {
      workflow: producingWorkflow,
      stage: { id: nodeId, version: deliveryStageVersion },
      scope: attemptScope,
      invocation: { ...identity, message: StageMessageKind.Invoke, inputs },
      result: { ...identity, message: StageMessageKind.Result, outcome, outputs },
    };
    accepted.set(`${runId}:${attemptId}`, attempt);
    return attempt;
  }
  const state = (
    nodeId: string,
    attemptId: string,
    selection: DispatchRunState["active"]["selection"],
  ): DispatchRunState => ({
    scope,
    workflow,
    active: { runId: dispatchRunId, nodeId, attemptId, selection },
  });
  return {
    accepted,
    artifacts,
    commit,
    imports,
    lookups,
    put,
    reader,
    requirements,
    requirementsAddress,
    scope,
    state,
  };
}
