import { isDeepStrictEqual } from "node:util";
import type { EffectiveScenario } from "../controller/intake/scenarios.js";
import { mappingFields, stableTaskId } from "../controller/intake/task-mapping.js";
import type { ReadyIntakeTask } from "../controller/intake/tasks.js";
import { DeliveryNode } from "../controller/workflow/delivery-contracts.js";
import {
  hasRoleFields,
  isRoleRecord,
  type RoleAdapter,
  type RoleAttemptIdentity,
  type RoleContract,
  RoleOutcomeKind,
  runRoleAdapter,
} from "./role-adapter.js";

export type PlanArtifact = Readonly<{
  requirementsDigest: string;
  tasks: readonly ReadyIntakeTask[];
}>;

export type PlanInput = PlanArtifact &
  Readonly<{
    scenarios: readonly Readonly<EffectiveScenario>[];
  }>;
export type PlanRoleAdapter = RoleAdapter<PlanInput>;
export type PlanRoleInvocation = Omit<RoleAttemptIdentity, "stage" | "role"> &
  Readonly<{ plan: PlanInput }>;

const plannerRole = "planner";
const taskFields = ["id", "description", "checked", ...mappingFields] as const;

function isMappingArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    Array.from(value).every(
      (item: unknown) => typeof item === "string" && item.length > 0 && item.trim() === item,
    ) &&
    new Set(value).size === value.length
  );
}

function copyTask(task: ReadyIntakeTask): ReadyIntakeTask {
  return Object.freeze({
    id: task.id,
    description: task.description,
    checked: task.checked,
    dependsOn: Object.freeze([...task.dependsOn]),
    scenarios: Object.freeze([...task.scenarios]),
    writeScope: Object.freeze([...task.writeScope]),
    checks: Object.freeze([...task.checks]),
  });
}

export function readPlanTasks(value: unknown): readonly ReadyIntakeTask[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const tasks: ReadyIntakeTask[] = [];
  const ids = new Set<string>();
  const entries: readonly unknown[] = value;
  for (const raw of entries) {
    if (!isRoleRecord(raw) || !hasRoleFields(raw, taskFields)) {
      return undefined;
    }
    const { id, description, checked, dependsOn, scenarios, writeScope, checks } = raw;
    if (
      typeof id !== "string" ||
      !stableTaskId.test(id) ||
      ids.has(id) ||
      typeof description !== "string" ||
      description.length === 0 ||
      typeof checked !== "boolean" ||
      !isMappingArray(dependsOn) ||
      !isMappingArray(scenarios) ||
      scenarios.length === 0 ||
      !isMappingArray(writeScope) ||
      !isMappingArray(checks) ||
      checks.length === 0
    ) {
      return undefined;
    }
    ids.add(id);
    tasks.push(copyTask({ id, description, checked, dependsOn, scenarios, writeScope, checks }));
  }
  return Object.freeze(tasks);
}

function copyPlan({ requirementsDigest, tasks }: PlanArtifact): PlanArtifact {
  return Object.freeze({ requirementsDigest, tasks: Object.freeze(tasks.map(copyTask)) });
}

export function readPlanArtifact(value: unknown, input: PlanArtifact): PlanArtifact | undefined {
  const plan = copyPlan(input);
  return isDeepStrictEqual(value, plan) ? plan : undefined;
}

const planContract: RoleContract<PlanInput, PlanArtifact> = {
  prepareInput(input) {
    const scenarios = input.scenarios.map((scenario) => Object.freeze({ ...scenario }));
    return Object.freeze({ ...copyPlan(input), scenarios: Object.freeze(scenarios) });
  },
  readOutput: readPlanArtifact,
};

export async function runPlanRoleAdapter(
  adapter: PlanRoleAdapter,
  { plan, ...identity }: PlanRoleInvocation,
  signal?: AbortSignal,
) {
  const result = await runRoleAdapter(
    adapter,
    {
      ...identity,
      stage: DeliveryNode.Plan,
      role: plannerRole,
      scope: { allowedTools: [], writePaths: [] },
      input: plan,
    },
    planContract,
    signal,
  );
  return result.kind === RoleOutcomeKind.Succeeded
    ? { kind: result.kind, artifact: result.output }
    : result;
}
