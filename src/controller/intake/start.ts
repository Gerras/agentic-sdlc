import { realpath, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  createRequirement,
  incompleteArtifacts,
  isRecord,
  requireStockSchema,
  validateReadyChange,
} from "./openspec.js";
import { containedExisting, isCapabilitySegment, readOptionalText } from "./paths.js";
import { resolveScenarios } from "./scenarios.js";
import { bindTasks, parseTaskPlan } from "./tasks.js";

export interface IntakeRequest {
  project: string;
  specRoot: string;
  change: string;
  requirement?: string;
}

async function namedChecks(specRoot: string): Promise<Set<string>> {
  const text = await readOptionalText(specRoot, join(specRoot, "harness.json"));
  if (text === undefined) return new Set();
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

export async function startIntake(request: IntakeRequest) {
  const { change, requirement } = request;
  if (!isCapabilitySegment(change) || change.toLowerCase() === "archive") {
    throw new Error("Expected the name of an active OpenSpec change");
  }
  if (requirement !== undefined && !requirement.trim()) {
    throw new Error("--requirement must contain the requirement text");
  }
  if (
    requirement !== undefined &&
    (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(change) || change.length > 200)
  ) {
    throw new Error("A new OpenSpec change ID must be kebab-case and at most 200 characters");
  }
  const project = await realpath(request.project);
  const specRoot = await containedExisting(project, resolve(project, request.specRoot));
  if (basename(specRoot) !== "openspec" || !(await stat(specRoot)).isDirectory()) {
    throw new Error("--spec-root must select an openspec directory inside the project");
  }
  await requireStockSchema(specRoot);
  const checks = await namedChecks(specRoot);
  if (requirement !== undefined) await createRequirement(specRoot, change, requirement);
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
  const scenarioIds = incomplete.includes("specs")
    ? undefined
    : new Set(scenarios.map((s) => s.id));
  const { tasks, missingMappings } = bindTasks(plan, scenarioIds, checks);
  planning.push(...missingMappings);
  if (!scenarios.length) planning.push("Identify the applicable OpenSpec scenarios");
  if (!planning.length) await validateReadyChange(specRoot, change);
  return {
    status: planning.length ? "planning_required" : "ready",
    project,
    specRoot,
    change,
    scenarios,
    tasks,
    planning,
    initialTaskIds: planning.length
      ? []
      : tasks.filter((t) => !t.checked && t.dependsOn?.length === 0).map((t) => t.id),
  };
}
