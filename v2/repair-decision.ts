import type { Context } from "@earendil-works/chord/context";
import type { Conversation } from "@earendil-works/pi-durable";
import { requireCandidate } from "./attempt.js";
import { artifactDigest } from "./bindings.js";
import { requireCriticalDecision } from "./critical.js";
import { exhaustedReason, report } from "./durable-report.js";
import { requireExhaustion, requireExhaustionRequest } from "./exhaustion.js";
import type { readBudget } from "./inference-budget.js";
import { deliverScopedDecision, type OperatorInput } from "./operator-response.js";
import { requirePlanDecision, requirePlanRequest } from "./plan-decision.js";
import { requireRepairCause } from "./repair-cause.js";
import {
  type CandidateDecision,
  DecisionKind,
  OperatorDecision,
  type RunState,
  RunStatus,
  WriterExecutionStatus,
} from "./workflow-state.js";

/** Validates the evidence and choices before the owner releases a local operator prompt. */
export function requireReviewableRequest(state: RunState, checkpoint: unknown, remaining: number) {
  const { pending } = state;
  if (pending?.kind === DecisionKind.Plan) {
    requirePlanRequest(state, pending, checkpoint, remaining);
  } else if (pending?.kind === DecisionKind.Exhaustion) {
    requireExhaustionRequest(state, pending, checkpoint, remaining);
  }
}

/** Commits the validated decision before the owner resumes native scheduling. */
export async function deliverDecision(
  root: Conversation,
  state: RunState,
  decision: OperatorInput,
  initialBudget: Awaited<ReturnType<typeof readBudget>>,
  checkpoint: unknown,
  context: Context,
) {
  const pending = state.pending;
  if (!pending) {
    throw new Error("Incompatible or stale operator decision");
  }
  if (pending.kind === DecisionKind.Plan || pending.kind === DecisionKind.Exhaustion) {
    return deliverScopedDecision(
      root,
      pending,
      decision,
      (current, token, remaining) =>
        pending.kind === DecisionKind.Plan
          ? requirePlanDecision(current, pending, token, checkpoint, remaining)
          : requireExhaustion(current, pending, token, checkpoint, remaining),
      context,
    );
  }
  if (typeof decision !== "string") {
    throw new Error("Feedback requires a pending Plan or Review decision");
  }
  if (pending.kind === DecisionKind.Critical) {
    requireCriticalDecision(state, pending, decision, checkpoint);
  } else {
    requireRepairDecision(state, pending, decision);
    if (initialBudget.remaining === 0) {
      return report(state, initialBudget, exhaustedReason(initialBudget));
    }
  }
  const delivered = await root.commit(
    (tx) => tx.signal(pending.taskId, OperatorDecision, pending.token, { token: decision }),
    context,
  );
  // A duplicate key does not prove the operator sent the same value. Resume the original signal.
  if (
    delivered !== "delivered" &&
    (pending.kind === DecisionKind.Critical || delivered !== "duplicate")
  ) {
    throw new Error(`Operator decision refused: ${delivered}`);
  }
}

/** Checks an already charged Repair against its original cause and current writer generation. */
function requireRepairDecision(state: RunState, pending: CandidateDecision, decision: string) {
  const execution = state.executions.at(-1);
  const matchedGeneration =
    pending.kind === DecisionKind.ApproveRepair
      ? state.status === RunStatus.Waiting &&
        pending.generation === (execution?.generation ?? 0) + 1
      : state.status === RunStatus.Interrupted &&
        execution?.status === WriterExecutionStatus.Interrupted &&
        pending.generation === execution.generation;
  if (
    !matchedGeneration ||
    pending.token !== decision ||
    pending.taskId !== state.repairTask ||
    pending.candidateDigest !== state.attempts[0]?.candidate.digest ||
    artifactDigest(pending.cause ?? null) !== artifactDigest(state.repairCause ?? null)
  ) {
    throw new Error("Incompatible or stale operator decision");
  }
  const { first } = requireRepairCause(state);
  requireCandidate(first);
}
