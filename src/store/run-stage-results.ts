import { isDeepStrictEqual } from "node:util";
import { DeliveryNode } from "../controller/workflow/delivery-contracts.js";
import {
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
} from "../controller/workflow/messages.js";
import type { WorkflowDispatchIntent } from "../generated/prisma/client.js";
import type { RunQueries } from "./run-connection.js";
import { countRepairTraversals } from "./run-repair-traversals.js";
import {
  checkedCompletion,
  resultCheckpoint,
  type StageCheckpoint,
  type StageCompletion,
  type StageReceipt,
  stageCheckpoints,
  successorCheckpoint,
  type TerminalStageCompletion,
} from "./run-stage-checkpoint.js";
import { listStageFailures } from "./run-stage-failures.js";

/** Reads a saved successor and checks its serialized message against its row identity. */
function readSuccessor(
  checkpoint: Exclude<StageCheckpoint, { node: typeof DeliveryNode.Accept }>,
  row: WorkflowDispatchIntent | null,
) {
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
export async function findStageReceipt(
  db: RunQueries,
  checkpoint: StageCheckpoint,
  invocation: StageInvocation,
): Promise<StageReceipt | undefined> {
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
      throw new Error(`Stored successor has no accepted ${checkpoint.label} result`);
    }
    return undefined;
  }

  const message: unknown = JSON.parse(saved.resultJson);
  const result = readStageMessage(message);
  if (result.message !== StageMessageKind.Result) {
    throw new Error(`Stored ${checkpoint.label} result is not a result message`);
  }
  const selected = resultCheckpoint(checkpoint, result.outcome);
  if (selected.node === DeliveryNode.Accept && next !== null) {
    throw new Error("Stored terminal Accept has an unexpected successor");
  }
  const { digest, ...completion } = checkedCompletion(selected, invocation, {
    result,
    artifactBytes: saved.artifact.bytes,
    ...(selected.node === DeliveryNode.Accept ? {} : { successor: readSuccessor(selected, next) }),
  });
  if (digest !== saved.artifactDigest) {
    throw new Error(`Stored ${checkpoint.label} artifact does not match its ledger digest`);
  }
  return completion;
}

/** Reads the one committed Accept decision for status and report projection. */
export async function findRunAcceptance(
  db: RunQueries,
  runId: string,
): Promise<RunAcceptance | undefined> {
  const rows = await db.workflowDispatchIntent.findMany({
    where: { runId, nodeId: DeliveryNode.Accept, stageResult: { isNot: null } },
  });
  const [row] = rows;
  if (row === undefined) {
    return undefined;
  }
  if (rows.length !== 1 || row.entryId !== null) {
    throw new Error("The run does not have a unique terminal Accept decision");
  }
  const message: unknown = JSON.parse(row.invocationJson);
  const invocation = readStageMessage(message);
  if (
    invocation.message !== StageMessageKind.Invoke ||
    invocation.runId !== runId ||
    invocation.attemptId !== row.attemptId ||
    invocation.nodeId !== DeliveryNode.Accept
  ) {
    throw new Error("Stored Accept does not match its invocation identity");
  }
  const completion = await findStageReceipt(db, stageCheckpoints[DeliveryNode.Accept], invocation);
  if (completion === undefined || completion.successor !== undefined) {
    throw new Error("Stored Accept is missing its terminal receipt");
  }
  return { invocation, reviewAttemptId: row.causeInvocationId, completion };
}

/** Supplies the terminal receipt and causal Review identity to report readers. */
export type RunAcceptance = {
  readonly invocation: StageInvocation;
  readonly reviewAttemptId: string;
  readonly completion: TerminalStageCompletion;
};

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

/** Reads a receipt whose outcome must queue another stage. */
export async function findStageCompletion(
  db: RunQueries,
  checkpoint: StageCheckpoint,
  invocation: StageInvocation,
): Promise<StageCompletion | undefined> {
  const receipt = await findStageReceipt(db, checkpoint, invocation);
  if (receipt !== undefined && receipt.successor === undefined) {
    throw new Error("Use the terminal receipt reader for Accept");
  }
  return receipt;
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
  if (successor === undefined) {
    return;
  }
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
