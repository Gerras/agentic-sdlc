import { isCapabilitySegment } from "./paths.js";
import { readTaskDocument } from "./task-document.js";
import { mappingFields, stableTaskId, type TaskMapping, taskMappingFence } from "./task-mapping.js";

export type IntakeTask = TaskMapping & {
  readonly id: string;
  readonly description: string;
  readonly checked: boolean;
};

export type ReadyIntakeTask = Required<IntakeTask>;

export function hasCompleteMapping(task: IntakeTask): task is ReadyIntakeTask {
  return mappingFields.every((field) => task[field] !== undefined);
}

export type TaskPlan = {
  readonly tasks: IntakeTask[];
  readonly missingMappings: string[];
  readonly referencedCapabilities: ReadonlySet<string>;
};

const numberedTaskId = /^\d+(?:\.\d+)+$/;

function readTaskId(
  label: string | undefined,
  mappings: ReadonlyMap<string, TaskMapping>,
): string | undefined {
  if (label === undefined) {
    return undefined;
  }

  const isBracketed = label.startsWith("[") && label.endsWith("]");
  const id = isBracketed ? label.slice(1, -1) : label;
  if (!stableTaskId.test(id)) {
    return undefined;
  }
  if (isBracketed || numberedTaskId.test(id)) {
    return id;
  }

  // A bare word is a task ID only when the author supplied its mapping.
  if (mappings.has(id) && !/^\d+$/.test(id)) {
    return id;
  }
  return undefined;
}

function isEncodedHeading(heading: string): boolean {
  try {
    return heading.length > 0 && encodeURIComponent(decodeURIComponent(heading)) === heading;
  } catch {
    return false;
  }
}

function scenarioCapability(reference: string, taskId: string): string {
  const separator = reference.lastIndexOf("#");
  const capability = reference.slice(0, separator);
  const headings = reference.slice(separator + 1).split("/");
  if (
    separator <= 0 ||
    !capability.split("/").every(isCapabilitySegment) ||
    headings.length !== 2 ||
    !headings.every(isEncodedHeading)
  ) {
    throw new Error(
      `Task ${taskId} has invalid scenario reference ${JSON.stringify(reference)}. Use capability#encodedRequirement/encodedScenario.`,
    );
  }
  return capability;
}

export function parseTaskPlan(markdown: string): TaskPlan {
  const { checkboxes, mappings } = readTaskDocument(markdown);
  const tasks = new Map<string, IntakeTask>();
  const missingMappings: string[] = [];
  const referencedCapabilities = new Set<string>();

  if (checkboxes.length === 0) {
    missingMappings.push("Add a labeled task checkbox to tasks.md.");
  }

  for (const checkbox of checkboxes) {
    const [, label, description] = /^(\S+)(?:\s+(.*))?$/.exec(checkbox.description) ?? [];
    const id = readTaskId(label, mappings);
    if (id === undefined) {
      missingMappings.push(
        `Give the checkbox at tasks.md line ${checkbox.line} a stable ID, such as [export-zero].`,
      );
      continue;
    }
    if (tasks.has(id)) {
      throw new Error(`Duplicate task ID ${id} at tasks.md line ${checkbox.line}.`);
    }

    const mapping = mappings.get(id);
    const missingFields = mappingFields.filter((field) => mapping?.[field] === undefined);
    if (missingFields.length > 0) {
      missingMappings.push(
        `Task ${id} needs ${missingFields.join(", ")} in the ${taskMappingFence} block.`,
      );
    }
    if (!description) {
      missingMappings.push(`Add a description for task ${id} at tasks.md line ${checkbox.line}.`);
    }
    if (mapping?.scenarios?.length === 0) {
      missingMappings.push(`Task ${id} needs at least one scenario in scenarios.`);
    }
    if (mapping?.checks?.length === 0) {
      missingMappings.push(`Task ${id} needs at least one named check in checks.`);
    }

    for (const scenario of mapping?.scenarios ?? []) {
      referencedCapabilities.add(scenarioCapability(scenario, id));
    }
    tasks.set(id, { id, description: description ?? "", checked: checkbox.done, ...mapping });
  }

  for (const id of mappings.keys()) {
    if (!tasks.has(id)) {
      missingMappings.push(
        `Add a matching [${id}] checkbox to tasks.md or remove its orphaned ${taskMappingFence} mapping.`,
      );
    }
  }
  return { tasks: [...tasks.values()], missingMappings, referencedCapabilities };
}

function validatePrerequisites(tasks: readonly IntakeTask[]): void {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visiting = new Set<string>();
  const visited = new Set<string>();

  function visit(task: IntakeTask): void {
    if (visited.has(task.id)) {
      return;
    }
    visiting.add(task.id);
    for (const prerequisite of task.dependsOn ?? []) {
      const dependency = byId.get(prerequisite);
      if (dependency === undefined) {
        throw new Error(
          `Task ${task.id} references unknown prerequisite ${JSON.stringify(prerequisite)}.`,
        );
      }
      if (visiting.has(prerequisite)) {
        throw new Error(
          `Task ${task.id} has cyclic prerequisite ${JSON.stringify(prerequisite)} (${[...visiting, prerequisite].join(" -> ")}).`,
        );
      }
      visit(dependency);
    }
    visiting.delete(task.id);
    visited.add(task.id);
  }

  for (const task of tasks) {
    visit(task);
  }
}

export function bindTasks(
  plan: TaskPlan | string,
  scenarioIds: ReadonlySet<string> | undefined,
  checkIds: ReadonlySet<string>,
): { tasks: IntakeTask[]; missingMappings: string[] } {
  const { tasks, missingMappings } = typeof plan === "string" ? parseTaskPlan(plan) : plan;
  validatePrerequisites(tasks);
  for (const task of tasks) {
    for (const scenario of task.scenarios ?? []) {
      if (scenarioIds !== undefined && !scenarioIds.has(scenario)) {
        throw new Error(`Task ${task.id} references unknown scenario ${JSON.stringify(scenario)}.`);
      }
    }
    for (const check of task.checks ?? []) {
      if (!checkIds.has(check)) {
        throw new Error(`Task ${task.id} references unknown check ${JSON.stringify(check)}.`);
      }
    }
  }
  return { tasks, missingMappings };
}
