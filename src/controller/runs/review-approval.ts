import { isDeepStrictEqual } from "node:util";
import {
  type ReviewApproval,
  type ReviewInput,
  readReviewApproval,
} from "../../adapters/review-role.js";
import type { RunRecord, StageCompletion } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import { DeliveryArtifactType, DeliveryNode, DeliveryPort } from "../workflow/delivery.js";
import {
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
  type StageResult,
} from "../workflow/messages.js";
import { digestBytes } from "./manifest-digest.js";
import { prepareResultSuccessor } from "./result-successor.js";
import type { ReviewArtifacts } from "./review-result.js";

/** Records the approval of B and resolves the pinned Accept inputs from the Review receipt. */
export async function prepareReviewApproval(
  run: RunRecord,
  invocation: StageInvocation,
  input: ReviewInput,
  approval: ReviewApproval,
  { planBytes, candidateBytes, checkBytes }: ReviewArtifacts,
): Promise<StageCompletion> {
  const artifactBytes = Buffer.from(
    JSON.stringify({
      candidateDigest: approval.candidateDigest,
      planDigest: input.planDigest,
      requirementsDigest: input.requirementsDigest,
      checkEvidenceDigest: input.checkEvidenceDigest,
      scenarioIds: approval.scenarioIds,
    }),
  );
  const { version, runId, nodeId, attemptId } = invocation;
  const result: StageResult = {
    version,
    runId,
    nodeId,
    attemptId,
    message: StageMessageKind.Result,
    outcome: approval.outcome,
    outputs: {
      [DeliveryPort.Approval]: {
        type: DeliveryArtifactType.Approval,
        digest: digestBytes(artifactBytes),
      },
    },
  };
  const successor = await prepareResultSuccessor(run, invocation, {
    result,
    port: DeliveryPort.Approval,
    bytes: artifactBytes,
    destination: DeliveryNode.Accept,
    carriedInputs: {
      [DeliveryPort.Plan]: planBytes,
      [DeliveryPort.Candidate]: candidateBytes,
      [DeliveryPort.Evidence]: checkBytes,
    },
  });
  return { result, artifactBytes, successor };
}

/** Validates the saved approval and exact Accept handoff before stopping at the checkpoint. */
export async function verifyReviewApproval(
  run: RunRecord,
  invocation: StageInvocation,
  saved: StageCompletion,
  input: ReviewInput,
  artifacts: ReviewArtifacts,
): Promise<void> {
  const payload: unknown = JSON.parse(Buffer.from(saved.artifactBytes).toString("utf8"));
  const approval = isRecord(payload)
    ? readReviewApproval(
        {
          outcome: saved.result.outcome,
          candidateDigest: payload.candidateDigest,
          scenarioIds: payload.scenarioIds,
        },
        input,
      )
    : undefined;
  if (approval === undefined) {
    throw new Error("Stored Review approval does not match the repaired candidate and scenarios");
  }
  const expected = await prepareReviewApproval(run, invocation, input, approval, artifacts);
  if (
    !Buffer.from(expected.artifactBytes).equals(saved.artifactBytes) ||
    !isDeepStrictEqual(saved.result, readStageMessage(expected.result)) ||
    !isDeepStrictEqual(saved.successor, expected.successor)
  ) {
    throw new Error("Stored Review approval does not match its sealed Accept handoff");
  }
}
