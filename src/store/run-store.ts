import { randomUUID } from "node:crypto";
import type { StageInvocation } from "../controller/workflow/messages.js";
import { appendPolicyEvent } from "./policy-events.js";
import {
  openRunConnection,
  type RunConnection,
  type RunQueries,
  readOnlyRunConnection,
  readRunLocation,
} from "./run-connection.js";
import {
  acquireRunLease,
  completeInitialIntent,
  type EntryDispatch,
  findEntryDispatch,
  type ResolveEntryDispatch,
  reconcileEntryDispatch,
  releaseRunLease,
} from "./run-intents.js";
import {
  acquirePlanLease,
  completePlan,
  findPlanCompletion,
  type PlanCompletion,
  type PlanLease,
  type ReadPlanGrant,
} from "./run-plan.js";
import {
  listPlanFailures,
  type PlanFailureStatus,
  recordPlanFailure,
} from "./run-plan-failures.js";
import {
  type AcquireOutcome,
  type ChangeIdentity,
  type IntentCompletion,
  includeRunDetails,
  type RunLease,
  type RunOwner,
  type RunRecord,
  readRun,
  type StartIdentity,
  type StartOutcome,
  type StartRecord,
} from "./run-record.js";

import { lookupStart, startRun } from "./run-start.js";

export { IntentStatus } from "../generated/prisma/enums.js";
export { PolicyVersionConflictError } from "./policy-events.js";
export type { EntryDispatch, ResolveEntryDispatch } from "./run-intents.js";
export { type PlanCompletion, PlanCompletionKind, type PlanLease } from "./run-plan.js";
export type {
  ChangeIdentity,
  RunLease,
  RunRecord,
  StartIdentity,
  StartRecord,
} from "./run-record.js";
export { AcquireOutcomeKind, RequestConflictError, StartOutcomeKind } from "./run-record.js";

async function listRuns(db: RunQueries, { specRoot, change }: ChangeIdentity) {
  const rows = await db.run.findMany({
    where: { specRoot, changeId: change },
    orderBy: { startSequence: "desc" },
    include: includeRunDetails,
  });
  return rows.map(readRun);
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
    return this.database.write((db) => startRun(db, input, generateUuid));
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
    return this.database.write((db) => acquireRunLease(db, runId, owner, replace));
  }

  release(lease: RunLease): Promise<boolean> {
    return this.database.write((db) => releaseRunLease(db, lease));
  }

  complete(
    lease: RunLease,
    completion: IntentCompletion,
    successor?: EntryDispatch | ResolveEntryDispatch,
  ): Promise<boolean> {
    return this.database.write((db) => completeInitialIntent(db, lease, completion, successor));
  }

  findEntryDispatch(runId: string, causeInvocationId: string): Promise<EntryDispatch | undefined> {
    return this.database.read((db) => findEntryDispatch(db, runId, causeInvocationId));
  }

  async ensureEntryDispatch(
    runId: string,
    causeInvocationId: string,
    successor: EntryDispatch,
  ): Promise<void> {
    await this.database.write((db) =>
      reconcileEntryDispatch(db, runId, causeInvocationId, successor),
    );
  }

  reconcileEntryDispatch(
    runId: string,
    causeInvocationId: string,
    resolve: ResolveEntryDispatch,
  ): Promise<EntryDispatch | undefined> {
    return this.database.write((db) =>
      reconcileEntryDispatch(db, runId, causeInvocationId, resolve),
    );
  }

  acquirePlan(
    entry: EntryDispatch,
    owner: RunOwner,
    replace: RunLease | undefined,
    readGrant: ReadPlanGrant,
    maxFailures: number,
  ) {
    return this.database.write((db) =>
      acquirePlanLease(db, entry, owner, replace, readGrant, maxFailures),
    );
  }

  completePlan(lease: PlanLease, completion: PlanCompletion, readGrant: ReadPlanGrant) {
    return this.database.write((db) => completePlan(db, lease, completion, readGrant));
  }

  findPlan(invocation: StageInvocation) {
    return this.database.read((db) => findPlanCompletion(db, invocation));
  }

  recordPlanFailure(lease: PlanLease, status: PlanFailureStatus) {
    return this.database.write((db) => recordPlanFailure(db, lease, status));
  }

  readPlanHistory(invocation: StageInvocation) {
    return this.database.read(async (db) => ({
      plan: await findPlanCompletion(db, invocation),
      failures: await listPlanFailures(db, invocation),
    }));
  }
}
