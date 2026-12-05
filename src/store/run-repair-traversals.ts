import { readRunStageInputs } from "../controller/runs/stage-dispatch.js";
import { WorkflowRouteKind } from "../controller/workflow/definition.js";
import { deliveryRepairContract } from "../controller/workflow/delivery.js";
import type { RunQueries } from "./run-connection.js";
import type { RunRecord } from "./run-record.js";

/** Counts committed repair successors from accepted reviews in the delivery fixture's single activation. */
export async function countRepairTraversals(db: RunQueries, runId: string): Promise<number> {
  const { from, to } = deliveryRepairContract;
  const reviews = await db.workflowDispatchIntent.findMany({
    where: { runId, nodeId: from, stageResult: { isNot: null } },
    select: { attemptId: true },
  });
  return db.workflowDispatchIntent.count({
    where: {
      runId,
      nodeId: to,
      causeInvocationId: { in: reviews.map(({ attemptId }) => attemptId) },
    },
  });
}

/** Checks the pinned allowance before the acceptance transaction adds its unique repair receipt. */
export async function canQueueRepair(db: RunQueries, run: RunRecord): Promise<boolean> {
  const { workflow } = readRunStageInputs(run);
  const { from, outcome, loopId } = deliveryRepairContract;
  const route = workflow.graph.transitions.find(
    (edge) => edge.from === from && edge.outcome === outcome,
  )?.route;
  const loop = workflow.graph.loops?.find(({ id }) => id === loopId);
  if (route?.kind !== WorkflowRouteKind.Stage || route.backEdge !== loopId || !loop) {
    throw new Error("Cannot charge repair without its pinned back edge and loop");
  }
  return (await countRepairTraversals(db, run.runId)) < loop.limit.maxTraversals;
}
