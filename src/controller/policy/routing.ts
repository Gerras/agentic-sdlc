import { digestRecord } from "../runs/manifest-digest.js";
import {
  PolicyAction,
  type PolicyContext,
  type PolicyDecision,
  type PolicyEvent,
  PolicyEventKind,
  type PolicyObservation,
  type PolicyStatus,
  type PolicyTask,
  type PolicyTaskStatus,
  RiskLevel,
  type RiskPolicy,
} from "./contracts.js";
import { canonicalScope, scopeContains } from "./policy-paths.js";
import { assessRisk, higherRisk, stagesFor } from "./risk.js";

export * from "./contracts.js";
export { readPolicyEvent } from "./events.js";
export { readRiskPolicy, readSealedRiskPolicy } from "./risk.js";

type TaskState = {
  readonly id: string;
  readonly declaredScope: readonly string[];
  readonly pendingChecks: readonly string[];
  readonly initiallyEligible: boolean;
  scope: readonly string[];
  action: PolicyAction;
  revision: string;
  risk: RiskLevel;
  generation: number;
  needsApproval: boolean;
  approved: boolean;
  readonly informational: string[];
  escalation: string | undefined;
};

function initialTask(context: PolicyContext, task: PolicyTask, eligible: boolean): TaskState {
  const scope = canonicalScope(task.writeScope ?? [], `Task ${task.id} writeScope`);
  const risk = assessRisk(context.policy, task.id, scope, PolicyAction.Edit);
  return {
    id: task.id,
    declaredScope: scope,
    scope,
    action: PolicyAction.Edit,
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

function observe(policy: RiskPolicy, task: TaskState, event: PolicyObservation): void {
  const { action, revision } = event;
  const scope = canonicalScope(event.scope, "Policy observation path");
  const scopeChanged =
    scope.length !== task.scope.length || scope.some((path, index) => path !== task.scope[index]);
  if (!scopeChanged && action === task.action && revision === task.revision) {
    return;
  }

  const scopeExpands = scope.some(
    (path) => !task.declaredScope.some((bound) => scopeContains(bound, path)),
  );
  const privilegeChanges = action !== PolicyAction.Edit && action !== task.action;
  const risk = higherRisk(task.risk, assessRisk(policy, task.id, scope, action));

  task.scope = scope;
  task.action = action;
  task.revision = revision;
  task.risk = risk;
  // Any changed decision inputs expire the old approval, even when they later return to prior values.
  task.generation += 1;
  task.needsApproval ||= scopeExpands || privilegeChanges || risk === RiskLevel.Critical;
  task.approved = false;
}

const decisionPurpose = { Approval: "approval", Grant: "grant" } as const;
type DecisionPurpose = (typeof decisionPurpose)[keyof typeof decisionPurpose];

function decision(
  context: PolicyContext,
  task: TaskState,
  purpose: DecisionPurpose,
): PolicyDecision {
  const { id: taskId, generation, action, scope, revision } = task;
  const key = digestRecord({
    purpose,
    runId: context.runId,
    manifestDigest: context.manifestDigest,
    taskId,
    generation,
    action,
    scope,
    revision,
  });
  return { key, action, scope, revision };
}

function applyEvent(context: PolicyContext, task: TaskState, event: PolicyEvent): void {
  switch (event.kind) {
    case PolicyEventKind.Observe:
      observe(context.policy, task, event);
      break;
    case PolicyEventKind.Informational:
      task.informational.push(event.reason);
      break;
    case PolicyEventKind.Approve: {
      const request = decision(context, task, decisionPurpose.Approval);
      if (!task.needsApproval || event.requestKey !== request.key) {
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

function taskStatus(context: PolicyContext, task: TaskState): PolicyTaskStatus {
  const { id, risk, pendingChecks, scope, action, revision, informational, escalation } = task;
  const approvalDecision =
    task.initiallyEligible && task.needsApproval
      ? decision(context, task, decisionPurpose.Approval)
      : undefined;

  const canGrant = task.initiallyEligible && (!task.needsApproval || task.approved);
  return {
    id,
    risk,
    stages: stagesFor(risk),
    pendingChecks,
    scope,
    action,
    revision,
    informational,
    ...(escalation === undefined ? {} : { escalation }),
    ...(!task.approved && approvalDecision !== undefined
      ? { approvalRequest: approvalDecision }
      : {}),
    ...(task.approved && approvalDecision !== undefined ? { approval: approvalDecision } : {}),
    ...(canGrant ? { prospectiveGrant: decision(context, task, decisionPurpose.Grant) } : {}),
  };
}

export function projectPolicy(
  context: PolicyContext,
  events: readonly PolicyEvent[],
): PolicyStatus {
  const initiallyEligible = new Set(context.initialTaskIds);
  const tasks = new Map<string, TaskState>();
  for (const task of context.tasks) {
    if (tasks.has(task.id)) {
      throw new Error(`Duplicate policy task ID ${task.id}.`);
    }
    tasks.set(task.id, initialTask(context, task, initiallyEligible.has(task.id)));
  }
  for (const taskId of initiallyEligible) {
    if (!tasks.has(taskId)) {
      throw new Error(`Unknown initially eligible policy task ${taskId}.`);
    }
  }

  for (const event of events) {
    const task = tasks.get(event.taskId);
    if (task === undefined || !task.initiallyEligible) {
      throw new Error(`Policy task ${event.taskId} is not initially eligible for a decision.`);
    }
    applyEvent(context, task, event);
  }

  const status = [...tasks.values()].map((task) => taskStatus(context, task));
  const byId = new Map(status.map((task) => [task.id, task]));
  return {
    eligibleTaskIds: [...initiallyEligible].filter(
      (taskId) => byId.get(taskId)?.prospectiveGrant !== undefined,
    ),
    tasks: status,
  };
}
