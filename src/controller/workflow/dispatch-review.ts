import { isRecord } from "../intake/openspec.js";
import {
  DeliveryArtifactType,
  DeliveryNode,
  DeliveryOutcome,
  deliveryRepairContract,
  deliveryWorkflowId,
} from "./delivery.js";
import type { DispatchPath } from "./dispatch-path.js";
import { readSealedArtifact } from "./dispatch-records.js";
import {
  DispatchEvidenceKind,
  type DispatchReader,
  type DispatchRunState,
  DispatchSelectionKind,
  type SealedDispatchArtifact,
} from "./dispatch-state.js";
import { readArtifactRef } from "./messages.js";

function objectPayload(artifact: SealedDispatchArtifact, label: string): Record<string, unknown> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(artifact.bytes));
  } catch (cause) {
    throw new Error(`Invalid ${label} payload`, { cause });
  }
  if (!isRecord(value)) {
    throw new Error(`Invalid ${label} payload`);
  }
  return value;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function reviewedScenarios(requirements: SealedDispatchArtifact): ReadonlySet<string> {
  const { scenarios } = objectPayload(requirements, "reviewed requirements");
  if (!Array.isArray(scenarios)) {
    throw new Error("Reviewed requirements are missing their scenario IDs");
  }
  const ids = new Set<string>();
  for (const scenario of scenarios) {
    if (!isRecord(scenario) || !nonempty(scenario.id) || ids.has(scenario.id)) {
      throw new Error("Reviewed requirements contain an invalid scenario ID");
    }
    ids.add(scenario.id);
  }
  return ids;
}

export async function validateReviewHandoff(
  state: DispatchRunState,
  reader: DispatchReader,
  path: DispatchPath,
  inputs: ReadonlyMap<string, SealedDispatchArtifact>,
): Promise<void> {
  if (
    state.workflow.graph.id !== deliveryWorkflowId ||
    path.kind !== DispatchSelectionKind.Transition
  ) {
    return;
  }
  const { from, outcome, to, requirementsPort, candidateBinding, findingsBinding } =
    deliveryRepairContract;
  const { invocation: review, result } = path.accepted;
  const target = state.active.nodeId;
  const isRepair = result.outcome === outcome && target === to;
  const isApproval = result.outcome === DeliveryOutcome.Approved && target === DeliveryNode.Accept;
  if (result.nodeId !== from || (!isRepair && !isApproval)) {
    return;
  }

  const requirements = inputs.get(requirementsPort);
  const requirementsRef = review.inputs[requirementsPort];
  if (requirementsRef === undefined || requirements === undefined) {
    throw new Error("Review handoff requires the reviewed and pinned requirements");
  }
  if (
    requirementsRef.type !== requirements.ref.type ||
    requirementsRef.digest !== requirements.ref.digest
  ) {
    throw new Error(
      `The reviewed requirements differ from the pinned requirements for "${target}"`,
    );
  }
  if (!isRepair) {
    return;
  }

  const candidate = inputs.get(candidateBinding.port);
  const feedback = inputs.get(findingsBinding.port);
  if (candidate === undefined || feedback === undefined) {
    throw new Error("Review repair requires the accepted review's candidate and findings");
  }
  const ids = reviewedScenarios(requirements);
  const { findings } = objectPayload(feedback, "review findings");
  if (!Array.isArray(findings) || findings.length === 0) {
    throw new Error("Accepted review repair has no findings");
  }
  const findingIds = new Set<string>();
  // A finding names a reviewed scenario and candidate, plus a typed evidence
  // reference. The controller looks up that attachment under this review.
  for (const finding of findings) {
    if (
      !isRecord(finding) ||
      !nonempty(finding.id) ||
      !nonempty(finding.scenarioId) ||
      !ids.has(finding.scenarioId)
    ) {
      throw new Error("Review finding does not identify a scenario in the reviewed requirements");
    }
    if (findingIds.has(finding.id)) {
      throw new Error(`Accepted review repeats finding ID ${JSON.stringify(finding.id)}`);
    }
    findingIds.add(finding.id);
    if (finding.candidateDigest !== candidate.ref.digest) {
      throw new Error(`Review finding "${finding.id}" does not identify the reviewed candidate`);
    }
    if (!isRecord(finding.evidence) || !nonempty(finding.evidence.id)) {
      throw new Error(`Review finding "${finding.id}" is missing supporting evidence`);
    }
    const evidence = await readSealedArtifact(
      reader,
      state.scope,
      {
        kind: DispatchEvidenceKind.Review,
        runId: review.runId,
        attemptId: review.attemptId,
        evidenceId: finding.evidence.id,
      },
      "Review supporting evidence",
      DeliveryArtifactType.ReviewEvidence,
      readArtifactRef(finding.evidence.ref, "Review finding evidence"),
    );
    const observation =
      evidence === undefined ? undefined : objectPayload(evidence, "review evidence");
    if (
      observation?.scenarioId !== finding.scenarioId ||
      observation.candidateDigest !== candidate.ref.digest ||
      !nonempty(observation.observation)
    ) {
      throw new Error(
        `Review evidence does not support finding "${finding.id}" on the reviewed candidate`,
      );
    }
  }
}
