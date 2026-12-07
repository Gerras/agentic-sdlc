import { randomUUID } from "node:crypto";
import { appendPolicyEvent } from "./policy-events.js";
import {
  hasCommittedRun,
  openRunConnection,
  type RunConnection,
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
  type AcquireOutcome,
  type ChangeIdentity,
  findRun,
  type IntentCompletion,
  listRuns,
  type RunLease,
  type RunOwner,
  type RunRecord,
  type StartIdentity,
  type StartOutcome,
  type StartRecord,
} from "./run-record.js";
import { findRunAcceptance, type RunAcceptance } from "./run-stage-results.js";
import { RunStageStore } from "./run-stage-store.js";
import { lookupStart, startRun } from "./run-start.js";

export { IntentStatus } from "../generated/prisma/enums.js";
export { PolicyVersionConflictError } from "./policy-events.js";
export type { EntryDispatch, ResolveEntryDispatch } from "./run-intents.js";
export type {
  ChangeIdentity,
  RunLease,
  RunRecord,
  StartIdentity,
  StartRecord,
} from "./run-record.js";
export { AcquireOutcomeKind, RequestConflictError, StartOutcomeKind } from "./run-record.js";
export type {
  StageCompletion,
  StageCompletion as PlanCompletion,
  StageReceipt,
  TerminalStageCompletion,
} from "./run-stage-checkpoint.js";
export {
  type ReadStageGrant,
  StageCompletionKind,
  StageCompletionKind as PlanCompletionKind,
  type StageLease,
  type StageLease as PlanLease,
} from "./run-stage-lease.js";
export type { RunAcceptance } from "./run-stage-results.js";

export class RunStore {
  readonly stages: RunStageStore;

  /** Opens the run and delivery-stage operations over the same ledger connection. */
  private constructor(private readonly database: RunConnection) {
    this.stages = new RunStageStore(database);
  }

  static async open(databasePath: string, expectedLedgerId?: string): Promise<RunStore> {
    return new RunStore(await openRunConnection(databasePath, expectedLedgerId));
  }

  static readRunLocation(databasePath: string, runId: string) {
    return readRunLocation(databasePath, runId);
  }

  /** Confirms the change has a run in the original ledger without upgrading it. */
  static hasCommittedRun(databasePath: string, ledgerId: string, change: ChangeIdentity) {
    return hasCommittedRun(databasePath, ledgerId, change);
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

  /** Reads the requested run with its initial receipt and current policy events. */
  findRun(runId: string): Promise<RunRecord | undefined> {
    return this.database.read((db) => findRun(db, runId));
  }

  listRuns(change: ChangeIdentity): Promise<RunRecord[]> {
    return this.database.read((db) => listRuns(db, change));
  }

  appendPolicyEvent(runId: string, expectedVersion: number, eventJson: string): Promise<void> {
    return this.database.write((db) => appendPolicyEvent(db, runId, expectedVersion, eventJson));
  }

  /** Publishes from one writer snapshot, including terminal decisions requested by the reader. */
  withChangeRuns(
    change: ChangeIdentity,
    publish: (
      runs: readonly RunRecord[],
      readAcceptance: (runId: string) => Promise<RunAcceptance | undefined>,
    ) => undefined | Promise<undefined>,
  ): Promise<void> {
    return this.database.write(async (db) => {
      await publish(await listRuns(db, change), (runId) => findRunAcceptance(db, runId));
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
}
