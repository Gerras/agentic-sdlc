import { randomUUID } from "node:crypto";
import type { PhaseHandler } from "@earendil-works/pi-durable";
import type { Acceptance } from "./acceptance.js";
import { type AcceptedPlan, artifactDigest } from "./bindings.js";
import { requireWorkspaceDigest } from "./candidate.js";
import { requirePlanReceipt } from "./delivery.js";
import { SignalKind, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import { finished } from "./durable-result.js";
import { Budget, budgetSummary } from "./inference-budget.js";
import {
  DecisionKind,
  OperatorDecision,
  type RunState,
  RunStatus,
  readTransactionalRun,
  writeRun,
} from "./workflow-state.js";

export const PlanAction = { Approve: "approve", Stop: "stop" } as const;
/** The local operator may release the proposed Plan or stop the delivery. */
export type PlanAction = (typeof PlanAction)[keyof typeof PlanAction];

/** Binds the private signal to the exact Plan producer and admitted edit. */
function requestFor(state: RunState, plan: AcceptedPlan, token: string, canApprove: boolean) {
  const { admission, workflowTask } = state;
  if (!admission.awaitPlanApproval || admission.pilot || !workflowTask || !token) {
    throw new Error("Invalid Plan approval request");
  }
  return {
    version: 1,
    kind: DecisionKind.Plan,
    token,
    taskId: workflowTask,
    runId: admission.runId,
    base: admission.base,
    task: admission.task.id,
    scope: plan.writeScope,
    requirementsDigest: admission.requirementsDigest,
    invocationId: plan.binding.invocationId,
    planDigest: plan.digest,
    choices: canApprove ? Object.values(PlanAction) : [PlanAction.Stop],
  } as const;
}

/** The native sleeping checkpoint and the private Run share this request. */
export type PlanRequest = ReturnType<typeof requestFor>;

/** Parks the validated Plan before any Implement generation is reserved. */
export function parkPlan(state: RunState, remaining: number) {
  const pending = requestFor(state, requirePlanReceipt(state), randomUUID(), remaining > 0);
  state.status = RunStatus.Waiting;
  state.pending = pending;
  return {
    status: TaskStatus.Sleeping,
    signals: [OperatorDecision.key(pending.token)],
    checkpoint: { phase: "plan-decision", pending },
  } as const;
}

/** Checks the request before signaling and again in the transaction consuming it. */
export function requirePlanDecision(
  state: RunState,
  pending: PlanRequest,
  decision: string,
  checkpoint: unknown,
  remaining: number,
) {
  const action = pending.choices.find((choice) => decision === `${choice}:${pending.token}`);
  if (
    !action ||
    state.status !== RunStatus.Waiting ||
    state.implementations.length > 0 ||
    state.attempts.length > 0 ||
    artifactDigest(state.pending ?? null) !== artifactDigest(pending) ||
    artifactDigest(checkpoint) !== artifactDigest({ phase: "plan-decision", pending }) ||
    artifactDigest(requestFor(state, requirePlanReceipt(state), pending.token, remaining > 0)) !==
      artifactDigest(pending)
  ) {
    throw new Error("Incompatible or stale Plan decision");
  }
  requireWorkspaceDigest(
    state.admission.root,
    state.admission.original,
    "Plan approval inputs changed",
  );
  return action;
}

/** Prevents a resumed writer from using a missing or superseded approval. */
export function requirePlanApproval(state: RunState, plan: AcceptedPlan) {
  const approval = state.decisions.find((item) => item.kind === DecisionKind.Plan);
  if (
    !approval ||
    approval.action !== PlanAction.Approve ||
    artifactDigest(approval) !==
      artifactDigest({
        ...requestFor(state, plan, approval.token, true),
        action: PlanAction.Approve,
      })
  ) {
    throw new Error("Missing current Plan approval");
  }
}

/** Commits the decision and its sole successor together under the existing run owner. */
export const resolvePlan: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "plan-decision" }>,
  DeliveryPhase,
  Acceptance | null,
  object
> = async (task, runtime, context) => {
  const { pending } = task.state.checkpoint;
  const signal = await runtime.readSignal(OperatorDecision, pending.token, context);
  if (signal?.kind !== SignalKind.Value || task.id !== pending.taskId) {
    throw new Error("Missing Plan decision");
  }
  await runtime.commit(async (tx) => {
    const state = await readTransactionalRun(tx, runtime.conversationId);
    const budget = budgetSummary(await tx.doc(Budget, runtime.conversationId));
    const action = requirePlanDecision(
      state,
      pending,
      signal.value.token,
      task.state.checkpoint,
      budget.remaining,
    );
    state.decisions.push({ ...pending, action });
    delete state.pending;
    state.status = RunStatus.Running;
    const next =
      action === PlanAction.Stop
        ? finished(state, null, "Developer declined the Plan.")
        : ({ status: TaskStatus.Running, checkpoint: { phase: "implement" } } as const);
    await writeRun(tx, runtime.conversationId, state);
    return next;
  }, context);
};
