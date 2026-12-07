import { isDeepStrictEqual } from "node:util";
import type { ImplementEdit } from "../../adapters/implement-role.js";
import {
  type ReviewFinding,
  type ReviewInput,
  readReviewFinding,
} from "../../adapters/review-role.js";
import type { RunRecord, StageCompletion } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import {
  DeliveryArtifactType,
  DeliveryNode,
  DeliveryPort,
  deliveryRepairContract,
} from "../workflow/delivery.js";
import {
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
  type StageResult,
} from "../workflow/messages.js";
import { digestBytes } from "./manifest-digest.js";
import { prepareResultSuccessor } from "./result-successor.js";
import { readRunStageInputs } from "./stage-dispatch.js";

const findingId = "missing-value";
const evidenceId = "missing-value-diff";

/** Holds the validated bytes available to the queued Review from its accepted predecessors. */
export type ReviewArtifacts = Readonly<{
  planBytes: Uint8Array;
  candidateBytes: Uint8Array;
  checkBytes: Uint8Array;
}>;

/** Resolves Review's requirements and checks the identities of each accepted input artifact. */
export function sealedReviewInput(
  run: RunRecord,
  invocation: StageInvocation,
  edit: ImplementEdit,
  { planBytes, candidateBytes, checkBytes }: ReviewArtifacts,
  repaired: boolean,
): ReviewInput {
  const { requirements, scenarios } = readRunStageInputs(run);
  const plan = { type: DeliveryArtifactType.Plan, digest: digestBytes(planBytes) };
  const candidate = { type: DeliveryArtifactType.Candidate, digest: digestBytes(candidateBytes) };
  const evidence = { type: DeliveryArtifactType.CheckEvidence, digest: digestBytes(checkBytes) };
  if (
    invocation.nodeId !== DeliveryNode.Review ||
    !isDeepStrictEqual(invocation.inputs[DeliveryPort.Requirements], requirements.ref) ||
    !isDeepStrictEqual(invocation.inputs[DeliveryPort.Plan], plan) ||
    !isDeepStrictEqual(invocation.inputs[DeliveryPort.Candidate], candidate) ||
    !isDeepStrictEqual(invocation.inputs[DeliveryPort.Evidence], evidence)
  ) {
    throw new Error("Cannot review without the sealed candidate, Plan and passing Verify evidence");
  }
  return {
    candidate: edit,
    candidateDigest: candidate.digest,
    requirementsDigest: requirements.ref.digest,
    planDigest: plan.digest,
    checkEvidenceDigest: evidence.digest,
    repaired,
    scenarios,
  };
}

/** Seals the finding and its typed attachment together and validates the pinned repair handoff. */
export async function prepareReviewCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  input: ReviewInput,
  finding: ReviewFinding,
  { planBytes, candidateBytes }: ReviewArtifacts,
): Promise<StageCompletion> {
  const { scenarioId, candidateDigest, observation } = finding;
  const supportingEvidence = { scenarioId, candidateDigest, observation };
  const evidenceBytes = Buffer.from(JSON.stringify(supportingEvidence));
  const evidence = {
    id: evidenceId,
    ref: { type: DeliveryArtifactType.ReviewEvidence, digest: digestBytes(evidenceBytes) },
  };
  const artifactBytes = Buffer.from(
    JSON.stringify({
      planDigest: input.planDigest,
      requirementsDigest: input.requirementsDigest,
      checkEvidenceDigest: input.checkEvidenceDigest,
      findings: [{ id: findingId, scenarioId, candidateDigest, evidence }],
      supportingEvidence,
    }),
  );
  const { version, runId, nodeId, attemptId } = invocation;
  const result: StageResult = {
    version,
    runId,
    nodeId,
    attemptId,
    message: StageMessageKind.Result,
    outcome: finding.outcome,
    outputs: {
      [DeliveryPort.Findings]: {
        type: DeliveryArtifactType.Findings,
        digest: digestBytes(artifactBytes),
      },
    },
  };
  const successor = await prepareResultSuccessor(run, invocation, {
    result,
    port: DeliveryPort.Findings,
    bytes: artifactBytes,
    destination: deliveryRepairContract.to,
    carriedInputs: { [DeliveryPort.Plan]: planBytes, [DeliveryPort.Candidate]: candidateBytes },
    reviewEvidence: { ...evidence, bytes: evidenceBytes },
  });
  return { result, artifactBytes, successor };
}

/** Revalidates the recorded handoff and returns the finding for the queued repair. */
export async function verifyReviewCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  saved: StageCompletion,
  input: ReviewInput,
  artifacts: ReviewArtifacts,
): Promise<ReviewFinding> {
  const payload: unknown = JSON.parse(Buffer.from(saved.artifactBytes).toString("utf8"));
  const finding =
    isRecord(payload) && isRecord(payload.supportingEvidence)
      ? readReviewFinding({ ...payload.supportingEvidence, outcome: saved.result.outcome }, input)
      : undefined;
  if (finding === undefined) {
    throw new Error("Stored Review evidence does not match the sealed review inputs");
  }
  const expected = await prepareReviewCompletion(run, invocation, input, finding, artifacts);
  if (
    !Buffer.from(expected.artifactBytes).equals(saved.artifactBytes) ||
    !isDeepStrictEqual(saved.result, readStageMessage(expected.result)) ||
    !isDeepStrictEqual(saved.successor, expected.successor)
  ) {
    throw new Error("Stored Review completion does not match its sealed repair handoff");
  }
  return finding;
}
