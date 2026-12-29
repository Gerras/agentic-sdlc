import { type AcceptedPlan, artifactDigest } from "./bindings.js";
import { DecisionKind, decisionVersion } from "./durable-contract.js";
import type { RunState } from "./workflow-state.js";

export const PlanAction = { Approve: "approve", Stop: "stop", Revise: "revise" } as const;
/** The developer can release the Plan, stop or request one bounded revision. */
export type PlanAction = (typeof PlanAction)[keyof typeof PlanAction];

/** Binds the private signal to the exact Plan producer and admitted edit. */
export function planRequest(
  state: RunState,
  plan: AcceptedPlan,
  token: string,
  canApprove: boolean,
) {
  const { admission, workflowTask } = state;
  if (!admission.awaitPlanApproval || admission.pilot || !workflowTask || !token) {
    throw new Error("Invalid Plan approval request");
  }
  const runnable = canApprove && !plan.revision;
  const choices: PlanAction[] = runnable
    ? [PlanAction.Approve, PlanAction.Stop]
    : [PlanAction.Stop];
  if (
    runnable &&
    state.replan?.invocationId !== plan.binding.invocationId &&
    admission.traversalLimits.replan
  ) {
    choices.push(PlanAction.Revise);
  }
  return {
    version: decisionVersion,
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
    choices,
  } as const;
}

/** The native sleeping checkpoint and the private Run share this request. */
export type PlanRequest = ReturnType<typeof planRequest>;

/** Binds the decision to its exact Plan, even after a later revision. */
export function requirePlanChoice(state: RunState, plan: AcceptedPlan, action: PlanAction) {
  const approval = state.decisions.find(
    (item) => item.kind === DecisionKind.Plan && item.invocationId === plan.binding.invocationId,
  );
  const { feedback: _feedback, ...scope } = approval ?? {};
  if (
    !approval ||
    approval.kind !== DecisionKind.Plan ||
    !approval.choices.includes(action) ||
    approval.action !== action ||
    artifactDigest(scope) !==
      artifactDigest({
        ...planRequest(state, plan, approval.token, true),
        action,
      })
  ) {
    throw new Error("Missing current Plan approval");
  }
  return approval;
}
