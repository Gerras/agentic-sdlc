import type { StageInvocation } from "../controller/workflow/messages.js";
import { IntentStatus } from "../generated/prisma/enums.js";
import type { RunQueries } from "./run-connection.js";
import { releaseRunLease } from "./run-intents.js";
import type { PlanLease } from "./run-plan.js";
import { readRunInteger } from "./run-record.js";

type PlanIdentity = Pick<StageInvocation, "runId" | "attemptId">;
export type PlanFailureStatus = typeof IntentStatus.failed | typeof IntentStatus.invalid_output;

export function countPlanFailures(db: RunQueries, { runId, attemptId }: PlanIdentity) {
  return db.workflowPlanFailure.count({ where: { runId, attemptId } });
}

export async function recordPlanFailure(
  db: RunQueries,
  lease: PlanLease,
  status: PlanFailureStatus,
) {
  if (!(await releaseRunLease(db, lease))) {
    return undefined;
  }
  const { runId, attemptId, generation } = lease;
  await db.workflowPlanFailure.create({
    data: { runId, attemptId, generation: BigInt(generation), status },
  });
  return countPlanFailures(db, lease);
}

export async function listPlanFailures(db: RunQueries, { runId, attemptId }: PlanIdentity) {
  const failures = await db.workflowPlanFailure.findMany({
    where: { runId, attemptId },
    orderBy: { generation: "asc" },
    select: { generation: true, status: true },
  });
  return failures.map(({ generation, status }) => {
    if (status !== IntentStatus.failed && status !== IntentStatus.invalid_output) {
      throw new Error("Invalid stored Plan failure status");
    }
    return { generation: readRunInteger(generation, "generation"), status };
  });
}
