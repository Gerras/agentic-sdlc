import { artifactDigest } from "../../../v2/bindings.js";
import {
  PolicyAction,
  type PolicyContext,
  type PolicyDecision,
  type PolicyEvent,
  PolicyEventKind,
  type PolicyObservation,
  type PolicyOperationDetails,
  type PolicyTask,
  type PolicyTaskStatus,
  RiskLevel,
  type RiskPolicy,
  requiresOperationDetails,
} from "./contracts.js";
import { canonicalScope, scopeContains } from "./policy-paths.js";
import { assessRisk, higherRisk, stagesFor } from "./risk.js";

/** Mutable inputs for computing a single task’s effective risk and grant. */
export type TaskState = {
  readonly id: string;
  readonly declaredScope: readonly string[];
  readonly pendingChecks: readonly string[];
  readonly initiallyEligible: boolean;
  scope: readonly string[];
  action: PolicyAction;
  details: PolicyOperationDetails | undefined;
  revision: string;
  risk: RiskLevel;
  generation: number;
  needsApproval: boolean;
  approved: boolean;
  readonly informational: string[];
  escalation: string | undefined;
};

/** Starts a policy evaluation at the task's declared scope and initial risk. */
export function initialTask(
  context: PolicyContext,
  task: PolicyTask,
  eligible: boolean,
): TaskState {
  const scope = canonicalScope(task.writeScope ?? [], `Task ${task.id} writeScope`);
  const risk = assessRisk(context.policy, task.id, scope, PolicyAction.Edit);
  return {
    id: task.id,
    declaredScope: scope,
    scope,
    action: PolicyAction.Edit,
    details: undefined,
    revision: context.manifestDigest,
    pendingChecks: task.checks ?? [],
    initiallyEligible: eligible,
    risk,
    generation: 0,
    needsApproval: risk === RiskLevel.Critical,
    approved: false,
    informational: [],
    escalation: undefined,
  };
}

/** Applies observed scope changes and expires grants tied to superseded input. */
function observe(policy: RiskPolicy, task: TaskState, event: PolicyObservation): void {
  const { action, details, revision } = event;
  const scope = canonicalScope(event.scope, "Policy observation path");
  const scopeChanged =
    scope.length !== task.scope.length || scope.some((path, index) => path !== task.scope[index]);
  const detailsChanged =
    details?.operation !== task.details?.operation ||
    details?.destination !== task.details?.destination;
  if (!scopeChanged && !detailsChanged && action === task.action && revision === task.revision) {
    return;
  }

  const scopeExpands = scope.some(
    (path) => !task.declaredScope.some((bound) => scopeContains(bound, path)),
  );
  const risk = higherRisk(task.risk, assessRisk(policy, task.id, scope, action));

  task.scope = scope;
  task.action = action;
  task.details = details;
  task.revision = revision;
  task.risk = risk;
  // Any changed decision inputs expire the old approval, even when they later return to prior values.
  task.generation += 1;
  task.needsApproval =
    scopeExpands ||
    action !== PolicyAction.Edit ||
    risk === RiskLevel.Critical ||
    task.escalation !== undefined;
  task.approved = false;
}

const decisionPurpose = { Approval: "approval", Grant: "grant" } as const;
type DecisionPurpose = (typeof decisionPurpose)[keyof typeof decisionPurpose];

/** Binds one approval or grant to the current scope, operation and revision. */
function decision(
  context: PolicyContext,
  task: TaskState,
  purpose: DecisionPurpose,
): PolicyDecision {
  const { id: taskId, generation, action, scope, revision, details } = task;
  const inputs = {
    action,
    scope,
    revision,
    ...(details === undefined
      ? {}
      : { details: { operation: details.operation, destination: details.destination } }),
  };
  const key = artifactDigest({
    purpose,
    runId: context.runId,
    manifestDigest: context.manifestDigest,
    taskId,
    generation,
    ...inputs,
  });
  return { key, ...inputs };
}

function awaitingOperation(task: TaskState): boolean {
  return requiresOperationDetails(task.action) && task.details === undefined;
}

/** Revalidates each policy input against the current task, including decisions read from history. */
export function applyEvent(context: PolicyContext, task: TaskState, event: PolicyEvent): void {
  switch (event.kind) {
    case PolicyEventKind.Observe:
      observe(context.policy, task, event);
      break;
    case PolicyEventKind.Informational:
      task.informational.push(event.reason);
      break;
    case PolicyEventKind.Approve: {
      const request = decision(context, task, decisionPurpose.Approval);
      const actionable = task.needsApproval && !awaitingOperation(task);
      if (!actionable || event.requestKey !== request.key) {
        throw new Error(`Approval for task ${task.id} does not match its current request key.`);
      }
      task.approved = true;
      task.escalation = undefined;
      break;
    }
    case PolicyEventKind.Escalate:
      if (task.escalation !== event.reason) {
        task.generation += 1;
        task.needsApproval = true;
        task.approved = false;
        task.escalation = event.reason;
      }
      break;
  }
}

export function taskStatus(context: PolicyContext, task: TaskState): PolicyTaskStatus {
  const { id, risk, pendingChecks, scope, action, revision, details, informational, escalation } =
    task;
  const missingOperation = awaitingOperation(task);
  const approvalDecision =
    task.initiallyEligible && task.needsApproval && !missingOperation
      ? decision(context, task, decisionPurpose.Approval)
      : undefined;

  const canGrant =
    task.initiallyEligible && !missingOperation && (!task.needsApproval || task.approved);
  return {
    id,
    risk,
    stages: stagesFor(risk),
    pendingChecks,
    scope,
    action,
    revision,
    ...(details === undefined ? {} : { details }),
    informational,
    ...(escalation === undefined ? {} : { escalation }),
    ...(missingOperation ? { awaitingOperation: true } : {}),
    ...(!task.approved && approvalDecision !== undefined
      ? { approvalRequest: approvalDecision }
      : {}),
    ...(task.approved && approvalDecision !== undefined ? { approval: approvalDecision } : {}),
    ...(canGrant ? { prospectiveGrant: decision(context, task, decisionPurpose.Grant) } : {}),
  };
}
