import { isDeepStrictEqual } from "node:util";
import { DeliveryNode } from "../controller/workflow/delivery-contracts.js";
import type { StageInvocation } from "../controller/workflow/messages.js";
import type { RunQueries } from "./run-connection.js";
import { claimRunLease, findEntryDispatch, releaseRunLease } from "./run-intents.js";
import {
  type AcquireOutcome,
  AcquireOutcomeKind,
  includeRunDetails,
  type RunLease,
  type RunOwner,
  type RunRecord,
  readRun,
} from "./run-record.js";
import { canQueueRepair } from "./run-repair-traversals.js";
import {
  checkedCompletion,
  type StageCheckpoint,
  type StageCompletion,
  stageCheckpoints,
} from "./run-stage-checkpoint.js";
import { countStageFailures } from "./run-stage-failures.js";
import { findStageCompletion, insertStageCompletion } from "./run-stage-results.js";

/** The current ownership generation and policy grant snapshot for a queued attempt. */
export interface StageLease extends RunLease {
  readonly attemptId: string;
  readonly grantDigest: string;
}

export const StageCompletionKind = {
  Accepted: "accepted",
  Replayed: "replayed",
  Blocked: "blocked",
  Stale: "stale",
} as const;

/** The disposition of a stage acceptance, including retries and ownership loss. */
export type StageCompletionKind = (typeof StageCompletionKind)[keyof typeof StageCompletionKind];

/** Computes the effective grant from the run snapshot under the writer lock. */
export type ReadStageGrant = (run: RunRecord) => string | undefined;

/** An ownership request with a policy projection and the stage's failure allowance. */
type StageClaim = {
  readonly owner: RunOwner;
  readonly replace: RunLease | undefined;
  readonly readGrant: ReadStageGrant;
  readonly maxFailures: number;
};

/** Resolves the exact queued attempt from the entry and its accepted predecessor chain. */
async function requireStageInvocation(
  db: RunQueries,
  run: RunRecord,
  checkpoint: StageCheckpoint,
  attemptId: string,
) {
  const entry = await findEntryDispatch(db, run.runId, run.intent.invocationId);
  const plan = entry?.invocation;
  if (checkpoint.node === DeliveryNode.Plan) {
    if (plan?.attemptId !== attemptId || plan.nodeId !== DeliveryNode.Plan) {
      throw new Error(`No Plan entry for attempt "${attemptId}"`);
    }
    return plan;
  }

  const previous =
    plan?.nodeId === DeliveryNode.Plan
      ? await findStageCompletion(db, stageCheckpoints[DeliveryNode.Plan], plan)
      : undefined;
  if (checkpoint.node === DeliveryNode.Implement) {
    if (previous?.successor.attemptId !== attemptId) {
      throw new Error(`No accepted Plan successor for Implement attempt "${attemptId}"`);
    }
    return previous.successor;
  }
  const implementation =
    previous === undefined
      ? undefined
      : await findStageCompletion(db, stageCheckpoints[DeliveryNode.Implement], previous.successor);
  if (checkpoint.node === DeliveryNode.Verify) {
    if (implementation?.successor.attemptId !== attemptId) {
      throw new Error(`No accepted Implement successor for Verify attempt "${attemptId}"`);
    }
    return implementation.successor;
  }
  const verification =
    implementation === undefined
      ? undefined
      : await findStageCompletion(
          db,
          stageCheckpoints[DeliveryNode.Verify],
          implementation.successor,
        );
  if (verification?.successor.attemptId !== attemptId) {
    throw new Error(`No accepted Verify successor for Review attempt "${attemptId}"`);
  }
  return verification.successor;
}

/** Claims the exact durable invocation when its grant and failure allowance remain available. */
export async function acquireStageLease(
  db: RunQueries,
  checkpoint: StageCheckpoint,
  requested: StageInvocation,
  { owner, replace, readGrant, maxFailures }: StageClaim,
): Promise<
  | Exclude<AcquireOutcome, { kind: typeof AcquireOutcomeKind.Acquired }>
  | { kind: typeof AcquireOutcomeKind.Acquired; lease: StageLease }
  | { kind: typeof StageCompletionKind.Blocked }
> {
  const { runId, attemptId } = requested;
  const run = readRun(
    await db.run.findUniqueOrThrow({ where: { runId }, include: includeRunDetails }),
  );
  const invocation = await requireStageInvocation(db, run, checkpoint, attemptId);
  if (!isDeepStrictEqual(invocation, requested)) {
    throw new Error(`${checkpoint.label} invocation changed during acquisition`);
  }
  if (await findStageCompletion(db, checkpoint, invocation)) {
    return { kind: AcquireOutcomeKind.Finished };
  }
  const grantDigest = readGrant(run);
  if (grantDigest === undefined || (await countStageFailures(db, invocation)) >= maxFailures) {
    return { kind: StageCompletionKind.Blocked };
  }
  const acquired = await claimRunLease(db, run, owner, replace);
  if (acquired.kind === AcquireOutcomeKind.Acquired) {
    return { ...acquired, lease: { ...acquired.lease, attemptId, grantDigest } };
  }
  return acquired;
}

/** Accepts and advances a stage under the writer lock or returns its prior disposition. */
export async function completeStage(
  db: RunQueries,
  checkpoint: StageCheckpoint,
  lease: StageLease,
  submitted: StageCompletion,
  readGrant: ReadStageGrant,
): Promise<StageCompletionKind> {
  const { runId, attemptId } = lease;
  const run = readRun(
    await db.run.findUniqueOrThrow({ where: { runId }, include: includeRunDetails }),
  );
  const invocation = await requireStageInvocation(db, run, checkpoint, attemptId);
  const checked = checkedCompletion(checkpoint, invocation, submitted);
  const saved = await findStageCompletion(db, checkpoint, invocation);
  if (saved !== undefined) {
    const { digest: _digest, ...completion } = checked;
    if (!isDeepStrictEqual(saved, completion)) {
      throw new Error(`Conflicting ${checkpoint.label} result replay for attempt "${attemptId}"`);
    }
    return StageCompletionKind.Replayed;
  }
  if (!(await releaseRunLease(db, lease))) {
    return StageCompletionKind.Stale;
  }
  const grantDigest = readGrant(run);
  if (grantDigest === undefined || grantDigest !== lease.grantDigest) {
    return StageCompletionKind.Blocked;
  }
  if (checkpoint.node === DeliveryNode.Review && !(await canQueueRepair(db, run))) {
    return StageCompletionKind.Blocked;
  }

  await insertStageCompletion(db, checkpoint, checked);
  return StageCompletionKind.Accepted;
}
