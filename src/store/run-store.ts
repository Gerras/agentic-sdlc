import { randomUUID } from "node:crypto";
import { IntentStatus } from "../generated/prisma/enums.js";
import { appendPolicyEvent } from "./policy-events.js";
import {
  openRunConnection,
  type RunConnection,
  type RunQueries,
  readOnlyRunConnection,
  readRunLocation,
} from "./run-connection.js";
import {
  type AcquireOutcome,
  AcquireOutcomeKind,
  type ChangeIdentity,
  type IntentCompletion,
  includeRunDetails,
  isRunId,
  RequestConflictError,
  type RunLease,
  type RunOwner,
  type RunRecord,
  readRun,
  readRunInteger,
  type StartIdentity,
  type StartOutcome,
  StartOutcomeKind,
  type StartRecord,
  sameLease,
} from "./run-record.js";

export { PolicyVersionConflictError } from "./policy-events.js";
export type {
  ChangeIdentity,
  RunLease,
  RunRecord,
  StartIdentity,
  StartRecord,
} from "./run-record.js";
export { AcquireOutcomeKind, RequestConflictError, StartOutcomeKind } from "./run-record.js";
export { IntentStatus };

const initialInvocationSuffix = "initial";
const maxRunIdAllocationAttempts = 16;

async function lookupStart(db: RunQueries, { requestKey, fingerprint }: StartIdentity) {
  const row = await db.run.findUnique({ where: { requestKey }, include: includeRunDetails });
  if (row && row.fingerprint !== fingerprint) {
    throw new RequestConflictError();
  }
  return row ? readRun(row) : undefined;
}

async function allocateRunId(db: RunQueries, generateUuid: () => string) {
  for (let attempt = 0; attempt < maxRunIdAllocationAttempts; attempt++) {
    const runId = generateUuid();
    if (!isRunId(runId)) {
      throw new Error("Run ID generator must return a lowercase UUIDv4");
    }
    const collision = await db.run.findUnique({ where: { runId }, select: { runId: true } });
    if (!collision) {
      return runId;
    }
  }
  throw new Error("Unable to allocate a unique run UUID");
}

async function listRuns(db: RunQueries, { specRoot, change }: ChangeIdentity) {
  const rows = await db.run.findMany({
    where: { specRoot, changeId: change },
    orderBy: { startSequence: "desc" },
    include: includeRunDetails,
  });
  return rows.map(readRun);
}

async function release(db: RunQueries, lease: RunLease): Promise<boolean> {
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

export class RunStore {
  private constructor(private readonly database: RunConnection) {}

  static async open(databasePath: string, expectedLedgerId?: string): Promise<RunStore> {
    return new RunStore(await openRunConnection(databasePath, expectedLedgerId));
  }

  static readRunLocation(databasePath: string, runId: string) {
    return readRunLocation(databasePath, runId);
  }

  static hasCommittedRun(
    databasePath: string,
    ledgerId: string,
    { specRoot, change }: ChangeIdentity,
  ): Promise<boolean> {
    return readOnlyRunConnection(databasePath, async (db) => {
      const ledger = await db.runStore.findUnique({
        where: { singleton: 1n },
        select: { ledgerId: true },
      });
      if (ledger?.ledgerId !== ledgerId) {
        throw new Error("The original ledger identity changed");
      }

      const run = await db.run.findFirst({
        where: { specRoot, changeId: change },
        select: { runId: true },
      });
      return run !== null;
    });
  }

  get ledgerId(): string {
    return this.database.ledgerId;
  }

  get databasePath(): string {
    return this.database.databasePath;
  }

  close(): Promise<void> {
    return this.database.close();
  }

  lookupStart(identity: StartIdentity): Promise<RunRecord | undefined> {
    return this.database.read((db) => lookupStart(db, identity));
  }

  start(input: StartRecord, generateUuid: () => string = randomUUID): Promise<StartOutcome> {
    return this.database.write(async (db) => {
      const existing = await lookupStart(db, input);
      if (existing) {
        return { kind: StartOutcomeKind.Replayed, run: existing };
      }

      const runId = await allocateRunId(db, generateUuid);
      const row = await db.run.create({
        data: {
          runId,
          requestKey: input.requestKey,
          fingerprint: input.fingerprint,
          project: input.project,
          specRoot: input.specRoot,
          changeId: input.change,
          intakeJson: input.intakeJson,
          manifestJson: input.manifestJson,
        },
      });
      const intent = await db.initialIntent.create({
        data: {
          runId,
          invocationId: `${runId}:${initialInvocationSuffix}`,
          stage: input.initialStage,
        },
      });
      return { kind: StartOutcomeKind.Created, run: readRun({ ...row, intent, policyEvents: [] }) };
    });
  }

  findRun(runId: string): Promise<RunRecord | undefined> {
    return this.database.read(async (db) => {
      const row = await db.run.findUnique({ where: { runId }, include: includeRunDetails });
      return row ? readRun(row) : undefined;
    });
  }

  listRuns(change: ChangeIdentity): Promise<RunRecord[]> {
    return this.database.read((db) => listRuns(db, change));
  }

  appendPolicyEvent(runId: string, expectedVersion: number, eventJson: string): Promise<void> {
    return this.database.write((db) => appendPolicyEvent(db, runId, expectedVersion, eventJson));
  }

  withChangeRuns(
    change: ChangeIdentity,
    publish: (runs: readonly RunRecord[]) => undefined,
  ): Promise<void> {
    return this.database.write(async (db) => {
      publish(await listRuns(db, change));
    });
  }

  // A caller must reconcile the old owner before presenting its observed lease for replacement.
  acquire(runId: string, owner: RunOwner, replace?: RunLease): Promise<AcquireOutcome> {
    return this.database.write(async (db) => {
      const row = await db.run.findUnique({ where: { runId }, include: includeRunDetails });
      if (!row) {
        throw new Error(`Unknown run ${runId}`);
      }
      const run = readRun(row);
      if (run.intent.status !== IntentStatus.pending) {
        return { kind: AcquireOutcomeKind.Finished };
      }
      if (run.lease && !sameLease(run.lease, replace)) {
        return { kind: AcquireOutcomeKind.Busy, lease: run.lease };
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
    });
  }

  release(lease: RunLease): Promise<boolean> {
    return this.database.write((db) => release(db, lease));
  }

  complete(lease: RunLease, completion: IntentCompletion): Promise<boolean> {
    return this.database.write(async (db) => {
      if (!(await release(db, lease))) {
        return false;
      }
      const rows = await db.initialIntent.updateMany({
        where: { runId: lease.runId, status: IntentStatus.pending },
        data: { status: completion.status, resultJson: completion.resultJson },
      });
      if (rows.count !== 1) {
        throw new Error(`No pending dispatch intent for writer of run ${lease.runId}`);
      }
      return true;
    });
  }
}
