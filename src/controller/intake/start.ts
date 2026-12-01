import { realpath, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { IntakeStatus } from "./intake-status.js";
import {
  createRequirement,
  incompleteArtifacts,
  isRecord,
  OpenSpecArtifact,
  requireStockSchema,
  validateReadyChange,
} from "./openspec.js";
import { containedExisting, isActiveChangeId, readOptionalText } from "./paths.js";
import { type EffectiveScenario, resolveScenarios, validateScenarioSteps } from "./scenarios.js";
import {
  bindTasks,
  hasCompleteMapping,
  type IntakeTask,
  parseTaskPlan,
  type ReadyIntakeTask,
} from "./tasks.js";

const newChangeIdMaxCharacters = 200;

export interface IntakeRequest {
  project: string;
  specRoot: string;
  change: string;
  requirement?: string;
}

type IntakeContext = {
  readonly project: string;
  readonly specRoot: string;
  readonly change: string;
  readonly scenarios: readonly EffectiveScenario[];
};

export type IntakeResult = IntakeContext &
  (
    | {
        readonly status: typeof IntakeStatus.Ready;
        readonly tasks: readonly ReadyIntakeTask[];
        readonly planning: readonly [];
        readonly initialTaskIds: readonly string[];
      }
    | {
        readonly status: typeof IntakeStatus.PlanningRequired;
        readonly tasks: readonly IntakeTask[];
        readonly planning: readonly string[];
        readonly initialTaskIds: readonly [];
      }
  );

async function namedChecks(specRoot: string): Promise<Set<string>> {
  const text = await readOptionalText(specRoot, join(specRoot, "harness.json"));
  if (text === undefined) {
    return new Set();
  }
  let profile: unknown;
  try {
    profile = JSON.parse(text);
  } catch (error) {
    throw new Error("Invalid JSON in the selected root's harness.json", { cause: error });
  }
  if (!isRecord(profile) || !Array.isArray(profile.checks)) {
    throw new Error("harness.json must contain a checks array of named checks");
  }
  const names = new Set<string>();
  for (const key of profile.checks) {
    if (typeof key !== "string" || !key.trim() || key !== key.trim() || names.has(key)) {
      throw new Error("harness.json check names must be distinct, nonempty strings");
    }
    names.add(key);
  }
  return names;
}

export async function prepareIntake(
  request: IntakeRequest,
  creationReceipt?: string,
  inspectPrepared?: (specRoot: string) => Promise<void>,
) {
  const { change, requirement } = request;
  if (!isActiveChangeId(change)) {
    throw new Error("Expected the name of an active OpenSpec change");
  }
  if (requirement !== undefined && !requirement.trim()) {
    throw new Error("--requirement must contain the requirement text");
  }
  if (
    requirement !== undefined &&
    (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(change) || change.length > newChangeIdMaxCharacters)
  ) {
    throw new Error(
      `A new OpenSpec change ID must be kebab-case and at most ${newChangeIdMaxCharacters} characters`,
    );
  }

  const project = await realpath(request.project);
  const specRoot = await containedExisting(project, resolve(project, request.specRoot));
  if (basename(specRoot) !== "openspec" || !(await stat(specRoot)).isDirectory()) {
    throw new Error("--spec-root must select an openspec directory inside the project");
  }
  await requireStockSchema(specRoot);
  const checks = await namedChecks(specRoot);
  if (requirement !== undefined) {
    await createRequirement(specRoot, change, requirement, creationReceipt, inspectPrepared);
  }
  return { project, specRoot, change, checks };
}

export async function startIntake(request: IntakeRequest): Promise<IntakeResult> {
  const { project, specRoot, change, checks } = await prepareIntake(request);
  const changes = await containedExisting(specRoot, join(specRoot, "changes"));
  const changeDir = await containedExisting(changes, join(changes, change));
  if (changeDir !== join(changes, change) || !(await stat(changeDir)).isDirectory()) {
    throw new Error(`Expected an active change directory for '${change}'`);
  }

  const incomplete = await incompleteArtifacts(specRoot, change);
  const planning = incomplete.map((id) => `Complete the OpenSpec ${id} artifact`);
  const markdown = await readOptionalText(changeDir, join(changeDir, "tasks.md"));
  const plan = parseTaskPlan(markdown ?? "");
  const scenarios = await resolveScenarios(specRoot, change, plan.referencedCapabilities);
  const scenarioIds = incomplete.includes(OpenSpecArtifact.Specs)
    ? undefined
    : new Set(scenarios.map((scenario) => scenario.id));
  const { tasks, missingMappings } = bindTasks(plan, scenarioIds, checks);
  planning.push(...missingMappings);
  if (scenarios.length === 0) {
    planning.push("Identify the applicable OpenSpec scenarios");
  }

  const context = { project, specRoot, change, scenarios };
  if (planning.length > 0) {
    return {
      ...context,
      status: IntakeStatus.PlanningRequired,
      tasks,
      planning,
      initialTaskIds: [],
    };
  }

  if (!tasks.every(hasCompleteMapping)) {
    throw new Error("Cannot mark intake ready with incomplete task mappings");
  }
  await validateReadyChange(specRoot, change);
  validateScenarioSteps(scenarios, tasks);

  return {
    ...context,
    status: IntakeStatus.Ready,
    tasks,
    planning: [],
    initialTaskIds: tasks
      .filter((task) => !task.checked && task.dependsOn.length === 0)
      .map((task) => task.id),
  };
}
