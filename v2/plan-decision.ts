import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type { Conversation, PhaseHandler } from "@earendil-works/pi-durable";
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

/** A Plan choice can carry private written feedback alongside its scoped command. */
export type OperatorInput = string | { token: string; feedback: string };
const feedbackLimitBytes = 2048;

/** Preserves the exact response, rejecting unsupported feedback before signaling. */
function response(input: OperatorInput): { token: string; feedback?: string } {
  if (typeof input === "string") {
    return { token: input };
  }
  if (!input.feedback.trim() || Buffer.byteLength(input.feedback) > feedbackLimitBytes) {
    throw new Error("Plan feedback must contain text within the permitted byte limit");
  }
  return input;
}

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

/** Identifies a retry of a committed choice without releasing a later request. */
export function replayPlanDecision(state: RunState, input: OperatorInput | undefined) {
  if (input === undefined) {
    return;
  }
  const { token, feedback } = response(input);
  const prior = state.decisions.find(
    (item) => item.kind === DecisionKind.Plan && token.endsWith(`:${item.token}`),
  );
  if (!prior) {
    return;
  }
  if (token !== `${prior.action}:${prior.token}` || prior.feedback !== feedback) {
    throw new Error("Conflicting Plan decision");
  }
  return prior;
}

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

/** Records the response alongside its native signal before scheduling, even if the CLI exits. */
export async function deliverPlanDecision(
  root: Conversation,
  pending: PlanRequest,
  input: OperatorInput,
  checkpoint: unknown,
  context: Context,
) {
  const { token, feedback } = response(input);
  await root.commit(async (tx) => {
    const state = await readTransactionalRun(tx, root.id);
    const { remaining } = budgetSummary(await tx.doc(Budget, root.id));
    const action = requirePlanDecision(state, pending, token, checkpoint, remaining);
    if (replayPlanDecision(state, input)) {
      return;
    }
    const record = { ...pending, action, ...(feedback === undefined ? {} : { feedback }) };
    const delivered = await tx.signal(pending.taskId, OperatorDecision, pending.token, {
      token: artifactDigest(record),
    });
    if (delivered !== "delivered") {
      throw new Error("Plan decision signal refused");
    }
    state.decisions.push(record);
    await writeRun(tx, root.id, state);
    return delivered;
  }, context);
}

/** Prevents a resumed writer from using a missing or superseded approval. */
export function requirePlanApproval(state: RunState, plan: AcceptedPlan) {
  const approval = state.decisions.find((item) => item.kind === DecisionKind.Plan);
  const { feedback: _feedback, ...scope } = approval ?? {};
  if (
    !approval ||
    approval.action !== PlanAction.Approve ||
    artifactDigest(scope) !==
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
    const recorded = state.decisions.find(
      (item) => item.kind === DecisionKind.Plan && item.token === pending.token,
    );
    if (!recorded || signal.value.token !== artifactDigest(recorded)) {
      throw new Error("Plan decision changed after signaling");
    }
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
    const next =
      action === PlanAction.Stop
        ? finished(state, null, "Developer declined the Plan.")
        : ({ status: TaskStatus.Running, checkpoint: { phase: "implement" } } as const);
    await writeRun(tx, runtime.conversationId, state);
    return next;
  }, context);
};
