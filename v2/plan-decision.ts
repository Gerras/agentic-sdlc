import { randomUUID } from "node:crypto";
import type { PhaseHandler } from "@earendil-works/pi-durable";
import { artifactDigest } from "./bindings.js";
import { requireWorkspaceDigest } from "./candidate.js";
import { requirePlanReceipt } from "./delivery.js";
import { SignalKind, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import type { DeliveryResult } from "./durable-result.js";
import { finished } from "./durable-result.js";
import { Budget, budgetSummary } from "./inference-budget.js";
import { recordedResponse } from "./operator-response.js";
import { PlanAction, type PlanRequest, planRequest } from "./plan-choice.js";
import { traversalBudget } from "./traversals.js";
import {
  OperatorDecision,
  type RunState,
  RunStatus,
  readTransactionalRun,
  writeRun,
} from "./workflow-state.js";

/** Parks the validated Plan before any Implement generation is reserved. */
export function parkPlan(state: RunState, remaining: number) {
  const pending = planRequest(state, requirePlanReceipt(state), randomUUID(), remaining > 0);
  state.status = RunStatus.Waiting;
  state.pending = pending;
  return {
    status: TaskStatus.Sleeping,
    signals: [OperatorDecision.key(pending.token)],
    checkpoint: { phase: "plan-decision", pending },
  } as const;
}

/** Checks the evidence and choices against the saved checkpoint before inspection or release. */
export function requirePlanRequest(
  state: RunState,
  pending: PlanRequest,
  checkpoint: unknown,
  remaining: number,
) {
  if (
    state.status !== RunStatus.Waiting ||
    state.implementations.length > 0 ||
    state.attempts.length > 0 ||
    artifactDigest(state.pending ?? null) !== artifactDigest(pending) ||
    artifactDigest(checkpoint) !== artifactDigest({ phase: "plan-decision", pending }) ||
    artifactDigest(planRequest(state, requirePlanReceipt(state), pending.token, remaining > 0)) !==
      artifactDigest(pending)
  ) {
    throw new Error("Incompatible or stale Plan decision");
  }
  requireWorkspaceDigest(
    state.admission.root,
    state.admission.original,
    "Plan approval inputs changed",
  );
}

/** Checks the action and the same request before signaling or consuming the decision. */
export function requirePlanDecision(
  state: RunState,
  pending: PlanRequest,
  decision: string,
  checkpoint: unknown,
  remaining: number,
) {
  const action = pending.choices.find((choice) => decision === `${choice}:${pending.token}`);
  if (!action) {
    throw new Error("Incompatible or stale Plan decision");
  }
  requirePlanRequest(state, pending, checkpoint, remaining);
  return action;
}

/** Commits the decision and its sole successor together under the existing run owner. */
export const resolvePlan: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "plan-decision" }>,
  DeliveryPhase,
  DeliveryResult,
  object
> = async (task, runtime, context) => {
  const { pending } = task.state.checkpoint;
  const signal = await runtime.readSignal(OperatorDecision, pending.token, context);
  if (signal?.kind !== SignalKind.Value || task.id !== pending.taskId) {
    throw new Error("Missing Plan decision");
  }
  let committed: PlanAction | undefined;
  await runtime.commit(async (tx) => {
    const state = await readTransactionalRun(tx, runtime.conversationId);
    const recorded = recordedResponse(state, pending, signal.value.token);
    const budget = budgetSummary(await tx.doc(Budget, runtime.conversationId));
    const action = requirePlanDecision(
      state,
      pending,
      `${recorded.action}:${pending.token}`,
      task.state.checkpoint,
      budget.remaining,
    );
    delete state.pending;
    state.status = RunStatus.Running;
    committed = action;
    if (action === PlanAction.Revise) {
      const { run, replan } = traversalBudget(state);
      if (!state.plan || !replan?.remaining || !run.remaining) {
        throw new Error("Missing Plan revision authority");
      }
      state.replan = { invocationId: randomUUID(), previousPlan: state.plan };
      await writeRun(tx, runtime.conversationId, state);
      return {
        status: TaskStatus.Running,
        checkpoint: { phase: "replan", invocationId: state.replan.invocationId },
      };
    }
    const next =
      action === PlanAction.Stop
        ? finished(state, null, "Developer declined the Plan.")
        : ({ status: TaskStatus.Running, checkpoint: { phase: "implement" } } as const);
    await writeRun(tx, runtime.conversationId, state);
    return next;
  }, context);
  if (committed === PlanAction.Revise) {
    process.stderr.write(`Plan revision committed PID ${process.pid}\n`);
  } else if (committed === PlanAction.Approve && pending.split) {
    process.stderr.write(`Split approved ${pending.runId} PID ${process.pid}\n`);
  }
};
