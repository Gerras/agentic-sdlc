import { randomUUID } from "node:crypto";
import { DeliveryNode } from "../controller/workflow/delivery-contracts.js";
import type { StageInvocation } from "../controller/workflow/messages.js";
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
import {
  listStageFailures,
  recordStageFailure,
  type StageFailureStatus,
} from "./run-stage-failures.js";
import {
  acquireStageLease,
  completeStage,
  type ReadStageGrant,
  type StageLease,
} from "./run-stage-lease.js";
import {
  findStageCompletion,
  type StageCompletion,
  stageCheckpoints,
  successorCheckpoint,
} from "./run-stage-results.js";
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
export {
  type ReadStageGrant,
  StageCompletionKind,
  StageCompletionKind as PlanCompletionKind,
  type StageLease,
  type StageLease as PlanLease,
} from "./run-stage-lease.js";
export type { StageCompletion, StageCompletion as PlanCompletion } from "./run-stage-results.js";

const planCheckpoint = stageCheckpoints[DeliveryNode.Plan];

export class RunStore {
  private constructor(private readonly database: RunConnection) {}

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

  /** Claims the queued Plan and snapshots its effective grant for acceptance. */
  acquirePlan(
    entry: EntryDispatch,
    owner: RunOwner,
    replace: RunLease | undefined,
    readGrant: ReadStageGrant,
    maxFailures: number,
  ) {
    const claim = { owner, replace, readGrant, maxFailures };
    return this.database.write((db) =>
      acquireStageLease(db, planCheckpoint, entry.invocation, claim),
    );
  }

  /** Accepts the Plan artifact and queues Implement in the same writer transaction. */
  completePlan(lease: StageLease, completion: StageCompletion, readGrant: ReadStageGrant) {
    return this.database.write((db) =>
      completeStage(db, planCheckpoint, lease, completion, readGrant),
    );
  }

  /** Reads the accepted Plan result and its queued Implement, if committed. */
  findPlan(invocation: StageInvocation) {
    return this.database.read((db) => findStageCompletion(db, planCheckpoint, invocation));
  }

  /** Claims the accepted predecessor's successor and snapshots its current policy grant. */
  acquireDeliverySuccessor(
    invocation: StageInvocation,
    owner: RunOwner,
    replace: RunLease | undefined,
    readGrant: ReadStageGrant,
    maxFailures: number,
  ) {
    const claim = { owner, replace, readGrant, maxFailures };
    return this.database.write((db) =>
      acquireStageLease(db, successorCheckpoint(invocation.nodeId), invocation, claim),
    );
  }

  /** Accepts a delivery successor result and queues its next invocation in the same transaction. */
  completeDeliverySuccessor(
    lease: StageLease,
    completion: StageCompletion,
    readGrant: ReadStageGrant,
  ) {
    return this.database.write((db) =>
      completeStage(
        db,
        successorCheckpoint(completion.result.nodeId),
        lease,
        completion,
        readGrant,
      ),
    );
  }

  /** Records a failed stage call for the current generation and releases its lease. */
  recordStageFailure(lease: StageLease, status: StageFailureStatus) {
    return this.database.write((db) => recordStageFailure(db, lease, status));
  }

  /** Reads acceptance and observed failures for the requested delivery stage in one snapshot. */
  readDeliveryStageHistory(invocation: StageInvocation) {
    const checkpoint =
      invocation.nodeId === DeliveryNode.Plan
        ? planCheckpoint
        : successorCheckpoint(invocation.nodeId);
    return this.database.read(async (db) => ({
      completion: await findStageCompletion(db, checkpoint, invocation),
      failures: await listStageFailures(db, invocation),
    }));
  }
}
