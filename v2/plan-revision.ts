import { isRecord } from "../src/controller/intake/openspec.js";
import { readMappingField, stableTaskId } from "../src/controller/intake/task-mapping.js";
import { bindTasks, type ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import { PolicyAction } from "../src/controller/policy/contracts.js";
import { canonicalScope } from "../src/controller/policy/policy-paths.js";
import { assessRisk, higherRisk } from "../src/controller/policy/risk.js";
import type { TaskRisk } from "./risk.js";

/** The trusted parent, decision and task namespace available only to a local Plan revision. */
export interface RevisionAuthority {
  parentInvocationId: string;
  parentPlanDigest: string;
  decisionDigest: string;
  occupiedTaskIds: readonly string[];
  risk: TaskRisk;
}

/** A proposed partition of the original task, with the original grant retained for both steps. */
export type PlanRevision = ReturnType<typeof validateRevision>;

/** Requires a nonempty, disjoint and complete distribution of each originally mapped set. */
function requirePartition(
  source: readonly string[],
  first: string[],
  child: string[],
  label: string,
) {
  const assigned = new Set([...first, ...child]);
  if (
    first.length === 0 ||
    child.length === 0 ||
    first.length + child.length !== source.length ||
    !source.every((id) => assigned.has(id))
  ) {
    throw new Error(`Invalid split: retain each ${label} exactly once`);
  }
}

/** Checks the named parent, source and mapped graph before presenting any operator request. */
export function validateRevision(
  value: unknown,
  source: ReadyIntakeTask,
  authority?: RevisionAuthority,
) {
  if (
    !authority ||
    !isRecord(value) ||
    Object.keys(value).length !== 4 ||
    value.parentInvocationId !== authority.parentInvocationId ||
    value.parentPlanDigest !== authority.parentPlanDigest ||
    !isRecord(value.prerequisite) ||
    Object.keys(value.prerequisite).length !== 2 ||
    !isRecord(value.child)
  ) {
    throw new Error("Invalid split parent or revision");
  }
  const { prerequisite, child } = value;
  const { id, sourceTaskId, steps } = child;
  if (typeof id !== "string" || !stableTaskId.test(id)) {
    throw new Error("Invalid split child ID");
  }
  if (sourceTaskId !== source.id) {
    throw new Error(`Task ${id} must identify exactly the selected source ${source.id}`);
  }
  if (authority.occupiedTaskIds.includes(id) || id === source.id) {
    throw new Error(`Task ${id} already exists in the approved change`);
  }
  if (
    Object.keys(child).length !== 7 ||
    !Array.isArray(steps) ||
    steps.length === 0 ||
    !steps.every((step): step is string => typeof step === "string" && Boolean(step.trim()))
  ) {
    throw new Error(`Invalid split mapping for task ${id}`);
  }
  const first = {
    ...source,
    scenarios: readMappingField("scenarios", prerequisite.scenarios, source.id),
    checks: readMappingField("checks", prerequisite.checks, source.id),
  };
  const next = {
    id,
    sourceTaskId,
    steps,
    checked: false,
    description: steps.join(" "),
    dependsOn: readMappingField("dependsOn", child.dependsOn, id),
    scenarios: readMappingField("scenarios", child.scenarios, id),
    checks: readMappingField("checks", child.checks, id),
    writeScope: readMappingField("writeScope", child.writeScope, id),
  };
  bindTasks(
    { tasks: [first, next], missingMappings: [], referencedCapabilities: new Set() },
    new Set(source.scenarios),
    new Set(source.checks),
  );
  if (next.dependsOn.length !== 1 || next.dependsOn[0] !== source.id) {
    throw new Error(`Task ${id} must depend on its source task`);
  }
  requirePartition(source.scenarios, first.scenarios, next.scenarios, "scenario");
  requirePartition(source.checks, first.checks, next.checks, "check");
  const scope = canonicalScope(next.writeScope, "Split scope");
  const risk = assessRisk(authority.risk.policy, id, scope, PolicyAction.Edit);
  if (
    JSON.stringify(source.writeScope) !== JSON.stringify(next.writeScope) ||
    higherRisk(authority.risk.level, risk) !== authority.risk.level
  ) {
    throw new Error(`Task ${id} exceeds the source scope or risk authorization`);
  }
  return {
    parentInvocationId: authority.parentInvocationId,
    parentPlanDigest: authority.parentPlanDigest,
    decisionDigest: authority.decisionDigest,
    prerequisite: first,
    child: next,
  };
}
