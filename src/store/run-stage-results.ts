import { isDeepStrictEqual } from "node:util";
import { digestBytes } from "../controller/runs/manifest-digest.js";
import {
  DeliveryArtifactType,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
} from "../controller/workflow/delivery-contracts.js";
import { sameAttempt } from "../controller/workflow/dispatch-records.js";
import {
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
  type StageResult,
} from "../controller/workflow/messages.js";
import type { WorkflowDispatchIntent } from "../generated/prisma/client.js";
import type { RunQueries } from "./run-connection.js";
import { countRepairTraversals } from "./run-repair-traversals.js";
import { listStageFailures } from "./run-stage-failures.js";

/** A successful single-artifact stage result and the invocation it queues. */
export interface StageCompletion {
  readonly result: StageResult;
  readonly artifactBytes: Uint8Array;
  readonly successor: StageInvocation;
}

export const stageCheckpoints = {
  [DeliveryNode.Plan]: {
    node: DeliveryNode.Plan,
    label: "Plan",
    outcome: DeliveryOutcome.Planned,
    artifactType: DeliveryArtifactType.Plan,
    port: DeliveryPort.Plan,
    next: DeliveryNode.Implement,
    nextLabel: "Implement",
    carryInputs: [],
  },
  [DeliveryNode.Implement]: {
    node: DeliveryNode.Implement,
    label: "Implement",
    outcome: DeliveryOutcome.Implemented,
    artifactType: DeliveryArtifactType.Candidate,
    port: DeliveryPort.Candidate,
    next: DeliveryNode.Verify,
    nextLabel: "Verify",
    carryInputs: [DeliveryPort.Requirements, DeliveryPort.Plan],
  },
  [DeliveryNode.Verify]: {
    node: DeliveryNode.Verify,
    label: "Verify",
    outcome: DeliveryOutcome.Passed,
    artifactType: DeliveryArtifactType.CheckEvidence,
    port: DeliveryPort.Evidence,
    next: DeliveryNode.Review,
    nextLabel: "Review",
    carryInputs: [DeliveryPort.Requirements, DeliveryPort.Plan, DeliveryPort.Candidate],
  },
  [DeliveryNode.Review]: {
    node: DeliveryNode.Review,
    label: "Review",
    outcome: DeliveryOutcome.ChangesRequested,
    artifactType: DeliveryArtifactType.Findings,
    port: DeliveryPort.Findings,
    successorPort: DeliveryPort.Feedback,
    next: DeliveryNode.Implement,
    nextLabel: "repair Implement",
    carryInputs: [DeliveryPort.Requirements, DeliveryPort.Plan, DeliveryPort.Candidate],
  },
} as const;

/** Persists the stage's declared artifact, outcome and successor identity. */
export type StageCheckpoint = (typeof stageCheckpoints)[keyof typeof stageCheckpoints];

/** Resolves the checkpoint for a stage reached through an accepted predecessor. */
export function successorCheckpoint(nodeId: string) {
  if (
    nodeId !== DeliveryNode.Implement &&
    nodeId !== DeliveryNode.Verify &&
    nodeId !== DeliveryNode.Review
  ) {
    throw new Error("Unsupported delivery successor checkpoint");
  }
  return stageCheckpoints[nodeId];
}

/** Validates the ledger identities and digest bindings before persisting or reading a result. */
export function checkedCompletion(
  checkpoint: StageCheckpoint,
  invocation: StageInvocation,
  completion: StageCompletion,
) {
  const result = readStageMessage(completion.result);
  const successor = readStageMessage(completion.successor);
  const artifactBytes = Uint8Array.from(completion.artifactBytes);
  const digest = digestBytes(artifactBytes);
  const artifactRef = { type: checkpoint.artifactType, digest };
  if (
    invocation.nodeId !== checkpoint.node ||
    result.message !== StageMessageKind.Result ||
    !sameAttempt(result, invocation) ||
    result.outcome !== checkpoint.outcome ||
    Object.keys(result.outputs).length !== 1 ||
    !isDeepStrictEqual(result.outputs[checkpoint.port], artifactRef)
  ) {
    throw new Error(
      `Invalid ${checkpoint.label} result or artifact for attempt "${invocation.attemptId}"`,
    );
  }
  const successorPort =
    checkpoint.node === DeliveryNode.Review ? checkpoint.successorPort : checkpoint.port;
  if (
    successor.message !== StageMessageKind.Invoke ||
    successor.runId !== result.runId ||
    successor.nodeId !== checkpoint.next ||
    successor.attemptId === result.attemptId ||
    !isDeepStrictEqual(successor.inputs[successorPort], artifactRef) ||
    checkpoint.carryInputs.some(
      (port) =>
        invocation.inputs[port] === undefined ||
        !isDeepStrictEqual(successor.inputs[port], invocation.inputs[port]),
    )
  ) {
    throw new Error(
      `Invalid ${checkpoint.nextLabel} successor for ${checkpoint.label} attempt "${result.attemptId}"`,
    );
  }
  return { result, successor, digest, artifactBytes };
}

/** Reads a saved successor and checks its serialized message against its row identity. */
function readSuccessor(checkpoint: StageCheckpoint, row: WorkflowDispatchIntent | null) {
  if (row === null || row.entryId !== null) {
    throw new Error(
      `Accepted ${checkpoint.label} is missing its ${checkpoint.nextLabel} successor`,
    );
  }
  const message: unknown = JSON.parse(row.invocationJson);
  const invocation = readStageMessage(message);
  if (
    invocation.message !== StageMessageKind.Invoke ||
    invocation.runId !== row.runId ||
    invocation.attemptId !== row.attemptId ||
    invocation.nodeId !== row.nodeId
  ) {
    throw new Error(
      `Stored ${checkpoint.nextLabel} successor does not match its invocation identity`,
    );
  }
  return invocation;
}

/** Reads a committed artifact, result and successor from a single transaction snapshot. */
export async function findStageCompletion(
  db: RunQueries,
  checkpoint: StageCheckpoint,
  invocation: StageInvocation,
): Promise<StageCompletion | undefined> {
  const { runId, attemptId } = invocation;
  const saved = await db.workflowStageResult.findUnique({
    where: { runId_attemptId: { runId, attemptId } },
    include: { artifact: true },
  });
  const next = await db.workflowDispatchIntent.findUnique({
    where: { runId_causeInvocationId: { runId, causeInvocationId: attemptId } },
  });
  if (saved === null) {
    if (next !== null) {
      throw new Error(
        `${checkpoint.nextLabel} successor has no accepted ${checkpoint.label} result`,
      );
    }
    return undefined;
  }

  const message: unknown = JSON.parse(saved.resultJson);
  const result = readStageMessage(message);
  if (result.message !== StageMessageKind.Result) {
    throw new Error(`Stored ${checkpoint.label} result is not a result message`);
  }
  const { digest, ...completion } = checkedCompletion(checkpoint, invocation, {
    result,
    artifactBytes: saved.artifact.bytes,
    successor: readSuccessor(checkpoint, next),
  });
  if (digest !== saved.artifactDigest) {
    throw new Error(`Stored ${checkpoint.label} artifact does not match its ledger digest`);
  }
  return completion;
}

/** Reads the requested checkpoint, retry history and committed repair charges in one snapshot. */
export async function readStageHistory(db: RunQueries, invocation: StageInvocation) {
  const { nodeId, runId } = invocation;
  const checkpoint =
    nodeId === DeliveryNode.Plan ? stageCheckpoints[nodeId] : successorCheckpoint(nodeId);
  return {
    completion: await findStageCompletion(db, checkpoint, invocation),
    failures: await listStageFailures(db, invocation),
    repairTraversals:
      nodeId === DeliveryNode.Review ? await countRepairTraversals(db, runId) : undefined,
  };
}

/** Inserts an accepted stage receipt atomically under the caller's writer transaction. */
export async function insertStageCompletion(
  db: RunQueries,
  checkpoint: StageCheckpoint,
  { artifactBytes, result, successor, digest }: ReturnType<typeof checkedCompletion>,
): Promise<void> {
  const { runId, attemptId } = result;
  const artifact = await db.workflowArtifact.findUnique({ where: { digest } });
  if (artifact === null) {
    await db.workflowArtifact.create({ data: { digest, bytes: artifactBytes } });
  } else if (!isDeepStrictEqual(Uint8Array.from(artifact.bytes), artifactBytes)) {
    throw new Error(`${checkpoint.label} artifact digest is already bound to different bytes`);
  }
  await db.workflowStageResult.create({
    data: { runId, attemptId, resultJson: JSON.stringify(result), artifactDigest: digest },
  });
  await db.workflowDispatchIntent.create({
    data: {
      runId,
      causeInvocationId: attemptId,
      nodeId: successor.nodeId,
      attemptId: successor.attemptId,
      invocationJson: JSON.stringify(successor),
    },
  });
}
