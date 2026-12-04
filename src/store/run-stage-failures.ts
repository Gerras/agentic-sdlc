import type { StageInvocation } from "../controller/workflow/messages.js";
import { IntentStatus } from "../generated/prisma/enums.js";
import type { RunQueries } from "./run-connection.js";
import { releaseRunLease } from "./run-intents.js";
import { readRunInteger } from "./run-record.js";
import type { StageLease } from "./run-stage-lease.js";

/** Identifies the same queued stage attempt across lease generations. */
type StageIdentity = Pick<StageInvocation, "runId" | "attemptId">;

/** A completed worker call that produced a failure or an invalid result. */
export type StageFailureStatus = typeof IntentStatus.failed | typeof IntentStatus.invalid_output;

/** Counts recorded caller-visible failures for the queued stage. */
export function countStageFailures(db: RunQueries, { runId, attemptId }: StageIdentity) {
  return db.workflowStageFailure.count({ where: { runId, attemptId } });
}

/** Releases the current lease and records one failed execution in the writer transaction. */
export async function recordStageFailure(
  db: RunQueries,
  lease: StageLease,
  status: StageFailureStatus,
) {
  if (!(await releaseRunLease(db, lease))) {
    return undefined;
  }
  const { runId, attemptId, generation } = lease;
  await db.workflowStageFailure.create({
    data: { runId, attemptId, generation: BigInt(generation), status },
  });
  return countStageFailures(db, lease);
}

/** Reads observed stage failures in execution order for history and diagnosis. */
export async function listStageFailures(db: RunQueries, { runId, attemptId }: StageIdentity) {
  const failures = await db.workflowStageFailure.findMany({
    where: { runId, attemptId },
    orderBy: { generation: "asc" },
    select: { generation: true, status: true },
  });
  return failures.map(({ generation, status }) => {
    if (status !== IntentStatus.failed && status !== IntentStatus.invalid_output) {
      throw new Error("Invalid stored stage failure status");
    }
    return { generation: readRunInteger(generation, "generation"), status };
  });
}
