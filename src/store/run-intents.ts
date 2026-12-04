import { isDeepStrictEqual } from "node:util";
import {
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
} from "../controller/workflow/messages.js";
import type { InitialIntent, WorkflowDispatchIntent } from "../generated/prisma/client.js";
import { IntentStatus } from "../generated/prisma/enums.js";
import type { RunQueries } from "./run-connection.js";
import {
  type AcquireOutcome,
  AcquireOutcomeKind,
  type IntentCompletion,
  includeRunDetails,
  type RunLease,
  type RunOwner,
  type RunRecord,
  readRun,
  readRunInteger,
  sameLease,
} from "./run-record.js";

export type EntryDispatch = {
  readonly entryId: string;
  readonly invocation: StageInvocation;
};

// The resolver runs under the SQLite writer lock. It must use only its supplied snapshot.
export type ResolveEntryDispatch = (
  run: RunRecord,
  existing: EntryDispatch | undefined,
) => Promise<EntryDispatch | undefined>;

type CauseIdentity = Pick<InitialIntent, "runId" | "invocationId">;

function checkedEntry(
  cause: CauseIdentity,
  entryId: string | null,
  message: unknown,
): EntryDispatch {
  if (typeof entryId !== "string" || entryId.trim().length === 0) {
    throw new Error("Expected a named workflow entry for the successor dispatch");
  }
  const invocation = readStageMessage(message);
  if (
    invocation.message !== StageMessageKind.Invoke ||
    invocation.runId !== cause.runId ||
    invocation.attemptId === cause.invocationId
  ) {
    throw new Error("Workflow entry dispatch must invoke a distinct attempt in its cause's run");
  }
  return { entryId, invocation };
}

function readEntry(row: WorkflowDispatchIntent, cause: CauseIdentity): EntryDispatch {
  const message: unknown = JSON.parse(row.invocationJson);
  const dispatch = checkedEntry(cause, row.entryId, message);
  if (
    row.runId !== cause.runId ||
    row.causeInvocationId !== cause.invocationId ||
    row.nodeId !== dispatch.invocation.nodeId ||
    row.attemptId !== dispatch.invocation.attemptId
  ) {
    throw new Error("Stored workflow entry dispatch does not match its invocation identity");
  }
  return dispatch;
}

async function requireSuccessfulCause(
  db: RunQueries,
  runId: string,
  causeInvocationId: string,
): Promise<CauseIdentity> {
  const cause = await db.initialIntent.findUnique({
    where: { runId, invocationId: causeInvocationId, status: IntentStatus.succeeded },
    select: { runId: true, invocationId: true, resultJson: true },
  });
  if (cause === null || cause.resultJson === null) {
    throw new Error(`No successful initial intent ${causeInvocationId} for run ${runId}`);
  }
  return cause;
}

function findEntryRow(db: RunQueries, runId: string, causeInvocationId: string) {
  return db.workflowDispatchIntent.findUnique({
    where: { runId_causeInvocationId: { runId, causeInvocationId } },
  });
}

async function insertEntry(db: RunQueries, cause: CauseIdentity, dispatch: EntryDispatch) {
  const { entryId, invocation } = dispatch;
  await db.workflowDispatchIntent.create({
    data: {
      runId: cause.runId,
      causeInvocationId: cause.invocationId,
      entryId,
      nodeId: invocation.nodeId,
      attemptId: invocation.attemptId,
      invocationJson: JSON.stringify(invocation),
    },
  });
}

export async function findEntryDispatch(
  db: RunQueries,
  runId: string,
  causeInvocationId: string,
): Promise<EntryDispatch | undefined> {
  const row = await findEntryRow(db, runId, causeInvocationId);
  if (row === null) {
    return undefined;
  }
  return readEntry(row, await requireSuccessfulCause(db, runId, causeInvocationId));
}

export async function reconcileEntryDispatch(
  db: RunQueries,
  runId: string,
  causeInvocationId: string,
  successor: EntryDispatch | ResolveEntryDispatch,
): Promise<EntryDispatch | undefined> {
  const cause = await requireSuccessfulCause(db, runId, causeInvocationId);
  const row = await findEntryRow(db, runId, causeInvocationId);
  const existing = row === null ? undefined : readEntry(row, cause);
  const resolved =
    typeof successor === "function"
      ? await successor(
          readRun(await db.run.findUniqueOrThrow({ where: { runId }, include: includeRunDetails })),
          existing,
        )
      : successor;
  const expected =
    resolved === undefined ? undefined : checkedEntry(cause, resolved.entryId, resolved.invocation);
  if (existing !== undefined && !isDeepStrictEqual(existing, expected)) {
    throw new Error(`Workflow entry for initial intent ${causeInvocationId} has different inputs`);
  }
  if (existing === undefined && expected !== undefined) {
    await insertEntry(db, cause, expected);
  }
  return existing ?? expected;
}

export async function acquireRunLease(
  db: RunQueries,
  runId: string,
  owner: RunOwner,
  replace?: RunLease,
): Promise<AcquireOutcome> {
  const row = await db.run.findUnique({ where: { runId }, include: includeRunDetails });
  if (!row) {
    throw new Error(`Unknown run ${runId}`);
  }
  const run = readRun(row);
  if (run.intent.status !== IntentStatus.pending) {
    return { kind: AcquireOutcomeKind.Finished };
  }
  return claimRunLease(db, run, owner, replace);
}

export async function claimRunLease(
  db: RunQueries,
  { runId, lease }: RunRecord,
  owner: RunOwner,
  replace: RunLease | undefined,
): Promise<Exclude<AcquireOutcome, { kind: typeof AcquireOutcomeKind.Finished }>> {
  if (lease && !sameLease(lease, replace)) {
    return { kind: AcquireOutcomeKind.Busy, lease };
  }

  const { generation } = await db.run.update({
    where: { runId },
    data: {
      ownerId: owner.ownerId,
      ownerPid: BigInt(owner.ownerPid),
      generation: { increment: 1n },
    },
    select: { generation: true },
  });
  return {
    kind: AcquireOutcomeKind.Acquired,
    lease: { ...owner, runId, generation: readRunInteger(generation, "generation") },
  };
}

export async function releaseRunLease(db: RunQueries, lease: RunLease): Promise<boolean> {
  const rows = await db.run.updateMany({
    where: {
      runId: lease.runId,
      ownerId: lease.ownerId,
      ownerPid: BigInt(lease.ownerPid),
      generation: BigInt(lease.generation),
    },
    data: { ownerId: null, ownerPid: null },
  });
  return rows.count === 1;
}

export async function completeInitialIntent(
  db: RunQueries,
  lease: RunLease,
  completion: IntentCompletion,
  successor?: EntryDispatch | ResolveEntryDispatch,
): Promise<boolean> {
  if (!(await releaseRunLease(db, lease))) {
    return false;
  }
  if (
    successor !== undefined &&
    typeof successor !== "function" &&
    completion.status !== IntentStatus.succeeded
  ) {
    throw new Error("Only a successful initial intent can create a workflow entry dispatch");
  }
  const [cause] = await db.initialIntent.updateManyAndReturn({
    where: { runId: lease.runId, status: IntentStatus.pending },
    data: { status: completion.status, resultJson: completion.resultJson },
    select: { runId: true, invocationId: true },
  });
  if (cause === undefined) {
    throw new Error(`No pending dispatch intent for writer of run ${lease.runId}`);
  }
  if (completion.status === IntentStatus.succeeded && successor !== undefined) {
    await reconcileEntryDispatch(db, cause.runId, cause.invocationId, successor);
  }
  return true;
}
