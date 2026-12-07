import { DeliveryNode } from "../controller/workflow/delivery-contracts.js";
import type { StageInvocation } from "../controller/workflow/messages.js";
import type { RunConnection } from "./run-connection.js";
import type { EntryDispatch } from "./run-intents.js";
import type { RunLease, RunOwner } from "./run-record.js";
import {
  type StageCompletion,
  type StageReceipt,
  stageCheckpoints,
  successorCheckpoint,
} from "./run-stage-checkpoint.js";
import { recordStageFailure, type StageFailureStatus } from "./run-stage-failures.js";
import {
  acquireStageLease,
  completeStage,
  type ReadStageGrant,
  type StageLease,
} from "./run-stage-lease.js";
import { findRunAcceptance, findStageCompletion, readStageHistory } from "./run-stage-results.js";

const planCheckpoint = stageCheckpoints[DeliveryNode.Plan];

/** Owns the delivery-stage transactions on the parent RunStore's ledger connection. */
export class RunStageStore {
  /** Shares the parent store's transaction queue and connection lifecycle. */
  constructor(private readonly database: Pick<RunConnection, "read" | "write">) {}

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

  /** Commits the delivery result and queues its next invocation when the stage has one. */
  completeDeliverySuccessor(
    lease: StageLease,
    completion: StageReceipt,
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

  /** Reads the run's committed terminal acceptance, including the original invocation. */
  findAcceptance(runId: string) {
    return this.database.read((db) => findRunAcceptance(db, runId));
  }

  /** Records a failed stage call for the current generation and releases its lease. */
  recordStageFailure(lease: StageLease, status: StageFailureStatus) {
    return this.database.write((db) => recordStageFailure(db, lease, status));
  }

  /** Reads the stage receipt, observed failures and any spent repair allowance in one snapshot. */
  readDeliveryStageHistory(invocation: StageInvocation) {
    return this.database.read((db) => readStageHistory(db, invocation));
  }
}
