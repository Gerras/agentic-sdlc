import { isDeepStrictEqual } from "node:util";
import { DeliveryNode, DeliveryOutcome } from "../controller/workflow/delivery-contracts.js";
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
  resultCheckpoint,
  type StageCheckpoint,
  type StageCompletion,
  stageCheckpoints,
  successorCheckpoint,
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
  let invocation = entry?.invocation;
  if (invocation?.nodeId !== DeliveryNode.Plan) {
    invocation = undefined;
  }
  // Each successor points to its unique accepted predecessor in the ledger.
  while (invocation !== undefined) {
    if (invocation.attemptId === attemptId && invocation.nodeId === checkpoint.node) {
      return invocation;
    }
    const previous =
      invocation.nodeId === DeliveryNode.Plan
        ? stageCheckpoints[DeliveryNode.Plan]
        : successorCheckpoint(invocation.nodeId);
    invocation = (await findStageCompletion(db, previous, invocation))?.successor;
  }
  throw new Error(`No queued ${checkpoint.label} invocation for attempt "${attemptId}"`);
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
  const selected = resultCheckpoint(checkpoint, submitted.result.outcome);
  const checked = checkedCompletion(selected, invocation, submitted);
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
  if (
    selected.node === DeliveryNode.Review &&
    selected.outcome === DeliveryOutcome.ChangesRequested &&
    !(await canQueueRepair(db, run))
  ) {
    return StageCompletionKind.Blocked;
  }

  await insertStageCompletion(db, selected, checked);
  return StageCompletionKind.Accepted;
}
