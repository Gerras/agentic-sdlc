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
import {
  claimRunLease,
  type EntryDispatch,
  findEntryDispatch,
  releaseRunLease,
} from "./run-intents.js";
import { countPlanFailures } from "./run-plan-failures.js";
import {
  type AcquireOutcome,
  AcquireOutcomeKind,
  includeRunDetails,
  type RunLease,
  type RunOwner,
  type RunRecord,
  readRun,
} from "./run-record.js";

export interface PlanCompletion {
  readonly result: StageResult;
  readonly artifactBytes: Uint8Array;
  readonly successor: StageInvocation;
}

export interface PlanLease extends RunLease {
  readonly attemptId: string;
  readonly grantDigest: string;
}

export const PlanCompletionKind = {
  Accepted: "accepted",
  Replayed: "replayed",
  Blocked: "blocked",
  Stale: "stale",
} as const;

type PlanCompletionKind = (typeof PlanCompletionKind)[keyof typeof PlanCompletionKind];
export type ReadPlanGrant = (run: RunRecord) => string | undefined;

async function requirePlanEntry(db: RunQueries, run: RunRecord, attemptId: string) {
  const entry = await findEntryDispatch(db, run.runId, run.intent.invocationId);
  if (entry?.invocation.attemptId !== attemptId || entry.invocation.nodeId !== DeliveryNode.Plan) {
    throw new Error(`No Plan entry for attempt "${attemptId}"`);
  }
  return entry.invocation;
}

function checkedCompletion(invocation: StageInvocation, completion: PlanCompletion) {
  const result = readStageMessage(completion.result);
  const successor = readStageMessage(completion.successor);
  const digest = digestBytes(completion.artifactBytes);
  const planRef = { type: DeliveryArtifactType.Plan, digest };
  if (
    result.message !== StageMessageKind.Result ||
    !sameAttempt(result, invocation) ||
    result.outcome !== DeliveryOutcome.Planned ||
    Object.keys(result.outputs).length !== 1 ||
    !isDeepStrictEqual(result.outputs[DeliveryPort.Plan], planRef)
  ) {
    throw new Error(`Invalid Plan result or artifact for attempt "${invocation.attemptId}"`);
  }
  if (
    successor.message !== StageMessageKind.Invoke ||
    successor.runId !== result.runId ||
    successor.nodeId !== DeliveryNode.Implement ||
    successor.attemptId === result.attemptId ||
    !isDeepStrictEqual(successor.inputs[DeliveryPort.Plan], planRef)
  ) {
    throw new Error(`Invalid Implement successor for Plan attempt "${result.attemptId}"`);
  }
  return { result, successor, digest, artifactBytes: Uint8Array.from(completion.artifactBytes) };
}

function readSuccessor(row: WorkflowDispatchIntent | null): StageInvocation {
  if (row === null || row.entryId !== null) {
    throw new Error("Accepted Plan is missing its Implement successor");
  }
  const message: unknown = JSON.parse(row.invocationJson);
  const invocation = readStageMessage(message);
  if (
    invocation.message !== StageMessageKind.Invoke ||
    invocation.runId !== row.runId ||
    invocation.attemptId !== row.attemptId ||
    invocation.nodeId !== row.nodeId
  ) {
    throw new Error("Stored Implement successor does not match its invocation identity");
  }
  return invocation;
}

export async function findPlanCompletion(
  db: RunQueries,
  invocation: StageInvocation,
): Promise<PlanCompletion | undefined> {
  const { runId, attemptId } = invocation;
  const saved = await db.workflowPlanResult.findUnique({
    where: { runId_attemptId: { runId, attemptId } },
    include: { artifact: true },
  });
  const next = await db.workflowDispatchIntent.findUnique({
    where: { runId_causeInvocationId: { runId, causeInvocationId: attemptId } },
  });
  if (saved === null) {
    if (next !== null) {
      throw new Error("Implement successor has no accepted Plan result");
    }
    return undefined;
  }

  const message: unknown = JSON.parse(saved.resultJson);
  const result = readStageMessage(message);
  if (result.message !== StageMessageKind.Result) {
    throw new Error("Stored Plan result is not a result message");
  }
  const { digest, ...completion } = checkedCompletion(invocation, {
    result,
    artifactBytes: saved.artifact.bytes,
    successor: readSuccessor(next),
  });
  if (digest !== saved.artifactDigest) {
    throw new Error("Stored Plan artifact does not match its ledger digest");
  }
  return completion;
}

export async function acquirePlanLease(
  db: RunQueries,
  entry: EntryDispatch,
  owner: RunOwner,
  replace: RunLease | undefined,
  readGrant: ReadPlanGrant,
  maxFailures: number,
): Promise<
  | Exclude<AcquireOutcome, { kind: typeof AcquireOutcomeKind.Acquired }>
  | { kind: typeof AcquireOutcomeKind.Acquired; lease: PlanLease }
  | { kind: typeof PlanCompletionKind.Blocked }
> {
  const { runId, attemptId } = entry.invocation;
  const run = readRun(
    await db.run.findUniqueOrThrow({ where: { runId }, include: includeRunDetails }),
  );
  const invocation = await requirePlanEntry(db, run, attemptId);
  if (!isDeepStrictEqual(invocation, entry.invocation)) {
    throw new Error("Plan entry changed during acquisition");
  }
  if (await findPlanCompletion(db, invocation)) {
    return { kind: AcquireOutcomeKind.Finished };
  }
  const grantDigest = readGrant(run);
  if (grantDigest === undefined || (await countPlanFailures(db, invocation)) >= maxFailures) {
    return { kind: PlanCompletionKind.Blocked };
  }
  const acquired = await claimRunLease(db, run, owner, replace);
  if (acquired.kind === AcquireOutcomeKind.Acquired) {
    return { ...acquired, lease: { ...acquired.lease, attemptId, grantDigest } };
  }
  return acquired;
}

export async function completePlan(
  db: RunQueries,
  lease: PlanLease,
  submitted: PlanCompletion,
  readGrant: ReadPlanGrant,
): Promise<PlanCompletionKind> {
  const { runId, attemptId } = lease;
  const run = readRun(
    await db.run.findUniqueOrThrow({ where: { runId }, include: includeRunDetails }),
  );
  const invocation = await requirePlanEntry(db, run, attemptId);
  const { digest, ...completion } = checkedCompletion(invocation, submitted);
  const saved = await findPlanCompletion(db, invocation);
  if (saved !== undefined) {
    if (!isDeepStrictEqual(saved, completion)) {
      throw new Error(`Conflicting Plan result replay for attempt "${attemptId}"`);
    }
    return PlanCompletionKind.Replayed;
  }
  if (!(await releaseRunLease(db, lease))) {
    return PlanCompletionKind.Stale;
  }
  const grantDigest = readGrant(run);
  if (grantDigest === undefined || grantDigest !== lease.grantDigest) {
    return PlanCompletionKind.Blocked;
  }

  const { artifactBytes, result, successor } = completion;
  const artifact = await db.workflowArtifact.findUnique({ where: { digest } });
  if (artifact === null) {
    await db.workflowArtifact.create({ data: { digest, bytes: artifactBytes } });
  } else if (!isDeepStrictEqual(Uint8Array.from(artifact.bytes), artifactBytes)) {
    throw new Error("Plan artifact digest is already bound to different bytes");
  }
  await db.workflowPlanResult.create({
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
  return PlanCompletionKind.Accepted;
}
