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
import { canonical, within } from "./worker-contract.js";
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

/** Both higher-risk classes require independent design and feature assessment. */
export function requiresArchitecture(level: RiskLevel) {
  return level === RiskLevel.High || level === RiskLevel.Critical;
}

/** Identifies unsupported gates using only fixed policy labels, safe for the terminal. */
export function riskHandoff(level: RiskLevel) {
  if (!requiresArchitecture(level)) {
    return;
  }
  const approval = level === RiskLevel.Critical ? " and explicit developer approval" : "";
  return `${level} risk. Developer: arrange architecture review, independent feature acceptance${approval} before delivery.`;
}

/** Projects only captured labels, leaving completed runs predating risk admission unclassified. */
export function riskSummary(
  risk: TaskRisk | RiskEscalation | undefined,
  architectureApproved?: boolean,
) {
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
  if ("tree" in risk) {
    const notice = "Verification stopped on an observed change.";
    return {
      level,
      stages,
      handoff: `${notice} ${handoff ?? "Developer: review scope and risk."}`,
    };
  }
  if ("action" in risk && handoff) {
    return {
      level,
      stages,
      handoff: `Write blocked. Expanded scope requires developer review. ${handoff}`,
    };
  }
  if (architectureApproved !== undefined && requiresArchitecture(level)) {
    return {
      level,
      stages,
      handoff: architectureApproved
        ? undefined
        : "Architecture unverified. Developer: inspect the design decision in the private report.",
    };
  }
  return { level, stages, handoff };
}

/** Binds the denied request or observed tree to the exact writer and original task evidence. */
export type RiskEscalation = Pick<TaskRisk, "level" | "stages"> & {
  tree?: string;
  action: PolicyAction;
  path: string;
  invocationId: string;
  generation: number;
  requirementsDigest: string;
  originalLevel: RiskLevel;
  originalScope: readonly string[];
};

/** Applies the admitted task, path and action rules to one repository-relative path. */
function pathRisk(admission: Pick<Admission, "risk" | "task">, path: string) {
  const action = scopeContains("contracts", path.toLowerCase())
    ? PolicyAction.ContractChange
    : PolicyAction.Edit;
  const observed = assessRisk(admission.risk.policy, admission.task.id, [path], action);
  const level = higherRisk(admission.risk.level, observed);
  return { level, stages: stagesFor(level), action, path };
}

/** Higher-risk approval covers only edits inside the admitted grant, never new privileges. */
export function writeRisk(
  admission: Pick<Admission, "risk" | "task" | "protectedPaths">,
  path: string,
) {
  const risk = pathRisk(admission, path);
  const approvedEdit =
    requiresArchitecture(admission.risk.level) &&
    risk.level === admission.risk.level &&
    risk.action === PolicyAction.Edit &&
    admission.task.writeScope.some((grant) => within(path, grant)) &&
    !admission.protectedPaths.some((grant) => within(path, grant));
  if (approvedEdit) {
    return;
  }
  return requiresArchitecture(risk.level) ? risk : undefined;
}

/** Checks every actual path and reports the highest-risk violation, regardless of Git order. */
export function sealedRisk(
  admission: Pick<Admission, "task" | "risk" | "protectedPaths">,
  paths: readonly string[],
) {
  let violation: ReturnType<typeof pathRisk> | undefined;
  for (const path of paths) {
    const risk = pathRisk(admission, path);
    const outside = !admission.task.writeScope.some((grant) => within(path, grant));
    const protectedPath = admission.protectedPaths.some((grant) => within(path, grant));
    const unsafe =
      path.includes("\\") ||
      canonical(path)
        .split("/")
        .some(
          (part) =>
            [".git", ".gitignore", ".gitattributes"].includes(part) ||
            part.includes(":") ||
            /[. ]$/u.test(part),
        );
    if (outside || protectedPath || unsafe || writeRisk(admission, path)) {
      if (!violation || higherRisk(violation.level, risk.level) !== violation.level) {
        violation = risk;
      }
    }
  }
  return violation;
}

/** The current writer has already been fenced in the native store. */
export class RiskStopped extends Error {}
