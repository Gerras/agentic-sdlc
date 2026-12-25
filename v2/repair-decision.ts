import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { requireCandidate } from "./attempt.js";
import { artifactDigest } from "./bindings.js";
import { exhaustedReason, report } from "./durable-report.js";
import type { readBudget } from "./inference-budget.js";
import { requireRepairCause } from "./repair-cause.js";
import {
  DecisionKind,
  OperatorDecision,
  type RunState,
  RunStatus,
  WriterExecutionStatus,
} from "./workflow-state.js";

/** Releases only the exact current repair gate, after validating evidence and remaining capacity. */
export async function deliverDecision(
  harness: Harness,
  state: RunState,
  decision: string,
  initialBudget: Awaited<ReturnType<typeof readBudget>>,
  context: Context,
) {
  const pending = state.pending;
  const execution = state.executions.at(-1);
  const matchedGeneration =
    pending?.kind === DecisionKind.ApproveRepair
      ? state.status === RunStatus.Waiting &&
        pending.generation === (execution?.generation ?? 0) + 1
      : state.status === RunStatus.Interrupted &&
        execution?.status === WriterExecutionStatus.Interrupted &&
        pending?.generation === execution.generation;
  if (
    !pending ||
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
  if (initialBudget.remaining === 0) {
    return report(state, initialBudget, exhaustedReason(initialBudget));
  }
  const delivered = await harness.signal(
    pending.taskId,
    OperatorDecision,
    pending.token,
    { token: decision },
    context,
  );
  if (delivered !== "delivered" && delivered !== "duplicate") {
    throw new Error(`Operator decision refused: ${delivered}`);
  }
}
