import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import {
  PolicyAction,
  PolicyStage,
  RiskLevel,
  type RiskPolicy,
} from "../src/controller/policy/contracts.js";
import { canonicalScope, scopeContains } from "../src/controller/policy/policy-paths.js";
import {
  assessRisk,
  higherRisk,
  readSealedRiskPolicy,
  stagesFor,
} from "../src/controller/policy/risk.js";
import { artifactDigest, requirementsIdentity } from "./bindings.js";
import type { Admission } from "./workflow-state.js";

/** The effective policy and task classification committed before any Pi role is dispatched. */
export type TaskRisk = {
  policy: RiskPolicy;
  level: RiskLevel;
  stages: readonly PolicyStage[];
};

/** Evaluates only the approved task and its declared write scope under the selected profile. */
export function taskRisk(policy: RiskPolicy, task: ReadyIntakeTask): TaskRisk {
  const scope = canonicalScope(task.writeScope, "Task write scope");
  const level = assessRisk(policy, task.id, scope, PolicyAction.Edit);
  return { policy, level, stages: stagesFor(level) };
}

/** Refuses changed rules or task evidence before a resumed owner can dispatch or release work. */
export function requireAdmissionRisk(admission: Admission) {
  const policy = readSealedRiskPolicy(admission.risk?.policy);
  const expected = taskRisk(policy, admission.task);
  if (
    artifactDigest(expected) !== artifactDigest(admission.risk) ||
    requirementsIdentity(admission) !== admission.requirementsDigest
  ) {
    throw new Error("Admitted task risk or requirements changed");
  }
}

/** Identifies unsupported gates using only fixed policy labels, safe for the terminal. */
export function riskHandoff(level: RiskLevel) {
  if (level !== RiskLevel.High && level !== RiskLevel.Critical) {
    return;
  }
  const approval = level === RiskLevel.Critical ? " and explicit developer approval" : "";
  return `${level} risk. Developer: arrange architecture review, independent feature acceptance${approval} before delivery.`;
}

/** Projects only captured labels, leaving completed runs predating risk admission unclassified. */
export function riskSummary(risk: TaskRisk | RiskEscalation | undefined) {
  if (!risk) {
    return;
  }
  const { level, stages } = risk;
  if (
    !Object.values(RiskLevel).includes(level) ||
    !stages.every((stage) => Object.values(PolicyStage).includes(stage))
  ) {
    throw new Error("Invalid recorded risk labels");
  }
  const handoff = riskHandoff(level);
  if ("action" in risk && handoff) {
    return {
      level,
      stages,
      handoff: `Write blocked. Expanded scope requires developer review. ${handoff}`,
    };
  }
  return { level, stages, handoff };
}

/** An observed escalation binds the denied action to the exact writer and original task evidence. */
export type RiskEscalation = Pick<TaskRisk, "level" | "stages"> & {
  action: PolicyAction;
  path: string;
  invocationId: string;
  generation: number;
  requirementsDigest: string;
  originalLevel: RiskLevel;
  originalScope: readonly string[];
};

/** Classifies a normalized writer path before the worker or SDK inspects that file. */
export function writeRisk(admission: Pick<Admission, "risk" | "task">, path: string) {
  const action = scopeContains("contracts", path.toLowerCase())
    ? PolicyAction.ContractChange
    : PolicyAction.Edit;
  const observed = assessRisk(admission.risk.policy, admission.task.id, [path], action);
  const level = higherRisk(admission.risk.level, observed);
  if (riskHandoff(level)) {
    return { level, stages: stagesFor(level), action, path };
  }
}

/** The current writer has already been fenced in the native store. */
export class RiskStopped extends Error {}
