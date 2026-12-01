import { isCapabilitySegment } from "./paths.js";

const mappingFields = ["dependsOn", "scenarios", "writeScope", "checks"] as const;

type TaskMapping = Partial<Record<(typeof mappingFields)[number], readonly string[]>>;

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

type Checkbox = { description: string; done: boolean; line: number };
type Fence = { marker: string; line: number; mappingLines?: string[] };

// OpenSpec 2.2.0 exposes its task parser inside the distribution, not at the package entry.
const openSpecEntry = import.meta.resolve("@fission-ai/openspec");
const pinnedOpenSpecTasks: { parseLocatedTaskLines(markdown: string): Checkbox[] } = await import(
  new URL("./utils/task-progress.js", openSpecEntry).href
);

const stableTaskId = /^[A-Za-z0-9]+(?:[_.-][A-Za-z0-9]+)*$/;
const numberedTaskId = /^\d+(?:\.\d+)+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readMappingField(field: string, value: unknown, taskId: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Task ${taskId} ${field} must be an array of strings.`);
  }
  const items: readonly unknown[] = value;
  const references = new Set<string>();
  for (const reference of items) {
    if (typeof reference !== "string" || reference === "" || reference.trim() !== reference) {
      throw new Error(
        `Task ${taskId} ${field} contains an invalid reference ${JSON.stringify(reference)}.`,
      );
    }
    if (references.has(reference)) {
      throw new Error(
        `Task ${taskId} ${field} contains duplicate reference ${JSON.stringify(reference)}.`,
      );
    }
    references.add(reference);
  }
  return [...references];
}

function validateScope(scope: string, taskId: string): void {
  const parts = scope.split(/[\\/]/);
  if (
    scope !== "." &&
    (scope.includes(":") ||
      scope.includes("\0") ||
      parts.some((part) => part === "" || part === "." || part === ".."))
  ) {
    throw new Error(
      `Task ${taskId} writeScope entry ${JSON.stringify(scope)} must be a repo-relative path without traversal.`,
    );
  }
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

// JSON.parse accepts duplicate object keys, which would silently replace a task or its scope.
// This scan runs after JSON parsing, when braces and property names are unambiguous.
function rejectDuplicateMappingKeys(source: string): void {
  const objects: { parentKey?: string; keys: Set<string> }[] = [];
  let lastKey: string | undefined;
  for (const [token, quoted, colon] of source.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}]/g)) {
    if (token === "{") {
      objects.push({ ...(lastKey === undefined ? {} : { parentKey: lastKey }), keys: new Set() });
      lastKey = undefined;
    } else if (token === "}") {
      objects.pop();
      lastKey = undefined;
    } else if (quoted !== undefined && colon !== undefined) {
      const key: unknown = JSON.parse(quoted);
      const object = objects.at(-1);
      if (typeof key !== "string" || object === undefined) continue;
      if (object.keys.has(key)) {
        const context =
          object.parentKey === undefined ? "harness-tasks" : `Task ${object.parentKey}`;
        throw new Error(`${context} has duplicate key ${JSON.stringify(key)}.`);
      }
      object.keys.add(key);
      lastKey = key;
    }
  }
}

function parseMappings(lines: string[], line: number): Map<string, TaskMapping> {
  const source = lines.join("\n");
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(`Invalid harness-tasks JSON at tasks.md line ${line}.`, { cause: error });
  }
  if (!isRecord(parsed)) {
    throw new Error(
      `The harness-tasks block at tasks.md line ${line} must be an object keyed by task ID.`,
    );
  }
  rejectDuplicateMappingKeys(source);

  const mappings = new Map<string, TaskMapping>();
  for (const [id, raw] of Object.entries(parsed)) {
    if (!stableTaskId.test(id) || !isRecord(raw)) {
      throw new Error(
        `Invalid harness-tasks mapping for task ${JSON.stringify(id)}. Use a stable task ID and an object.`,
      );
    }
    for (const field of Object.keys(raw)) {
      if (!mappingFields.some((expected) => expected === field)) {
        throw new Error(`Task ${id} has unknown mapping field ${JSON.stringify(field)}.`);
      }
    }
    const mapping: TaskMapping = {};
    for (const field of mappingFields) {
      if (Object.hasOwn(raw, field)) {
        mapping[field] = readMappingField(field, raw[field], id);
      }
    }
    for (const scope of mapping.writeScope ?? []) validateScope(scope, id);
    mappings.set(id, mapping);
  }
  return mappings;
}

function commentStart(line: string, offset: number): number {
  if (line.indexOf("<!--", offset) === -1) return -1;
  // Skip escaped delimiters and code spans with matching backtick runs.
  const tokens = /\\[\\`<]|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<!--/g;
  tokens.lastIndex = offset;
  for (const { 0: token, index } of line.matchAll(tokens)) {
    if (token === "<!--") return index;
  }
  return -1;
}

function maskCommentLine(line: string, inComment: boolean): [visible: string, inComment: boolean] {
  const beginsWithComment = inComment || line.trimStart().startsWith("<!--");
  let visible = "";
  let offset = 0;
  while (offset < line.length) {
    if (inComment) {
      const end = line.indexOf("-->", offset);
      if (end === -1) break;
      offset = end + 3;
      inComment = false;
    } else {
      const start = commentStart(line, offset);
      if (start === -1) {
        visible += line.slice(offset);
        break;
      }
      visible += line.slice(offset, start);
      offset = start + 4;
      inComment = true;
    }
  }
  return [beginsWithComment ? "" : visible, inComment];
}

function readTaskDocument(markdown: string): {
  checkboxes: Checkbox[];
  mappings: Map<string, TaskMapping>;
} {
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  let mappings: Map<string, TaskMapping> | undefined;
  let fence: Fence | undefined;
  let inComment = false;
  for (const [index, line] of lines.entries()) {
    const [, marker, trailing] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    const info = trailing?.trim();
    if (fence !== undefined) {
      lines[index] = "";
      if (marker?.startsWith(fence.marker) && info === "") {
        if (fence.mappingLines !== undefined)
          mappings = parseMappings(fence.mappingLines, fence.line);
        fence = undefined;
      } else {
        fence.mappingLines?.push(line);
      }
      continue;
    }
    if (!inComment && marker !== undefined && !(marker.startsWith("`") && info?.includes("`"))) {
      if (info === "harness-tasks" && mappings !== undefined) {
        throw new Error(
          `Duplicate harness-tasks block at tasks.md line ${index + 1}. Keep one block.`,
        );
      }
      fence = {
        marker,
        line: index + 1,
        ...(info === "harness-tasks" ? { mappingLines: [] } : {}),
      };
      lines[index] = "";
      continue;
    }
    [lines[index], inComment] = maskCommentLine(line, inComment);
  }
  if (fence?.mappingLines !== undefined) {
    throw new Error(`Unclosed harness-tasks block at tasks.md line ${fence.line}.`);
  }
  // OpenSpec's parser counts fenced and commented checkboxes. Keep source line numbers.
  return {
    checkboxes: pinnedOpenSpecTasks.parseLocatedTaskLines(lines.join("\n")),
    mappings: mappings ?? new Map(),
  };
}

export function parseTaskPlan(markdown: string): TaskPlan {
  const { checkboxes, mappings } = readTaskDocument(markdown);
  const tasks = new Map<string, IntakeTask>();
  const missingMappings: string[] = [];
  const referencedCapabilities = new Set<string>();

  if (checkboxes.length === 0) missingMappings.push("Add a labeled task checkbox to tasks.md.");
  for (const checkbox of checkboxes) {
    const [, label, description] = /^(\S+)(?:\s+(.*))?$/.exec(checkbox.description) ?? [];
    const bracketed =
      label?.startsWith("[") && label.endsWith("]") ? label.slice(1, -1) : undefined;
    const id = bracketed ?? label;
    if (
      id === undefined ||
      !stableTaskId.test(id) ||
      (bracketed === undefined &&
        !numberedTaskId.test(id) &&
        (!mappings.has(id) || /^\d+$/.test(id)))
    ) {
      missingMappings.push(
        `Give the checkbox at tasks.md line ${checkbox.line} a stable ID, such as [export-zero].`,
      );
      continue;
    }
    if (tasks.has(id))
      throw new Error(`Duplicate task ID ${id} at tasks.md line ${checkbox.line}.`);

    const mapping = mappings.get(id);
    const missingFields = mappingFields.filter((field) => mapping?.[field] === undefined);
    if (missingFields.length > 0) {
      missingMappings.push(
        `Task ${id} needs ${missingFields.join(", ")} in the harness-tasks block.`,
      );
    }
    if (!description)
      missingMappings.push(`Add a description for task ${id} at tasks.md line ${checkbox.line}.`);
    if (mapping?.scenarios?.length === 0)
      missingMappings.push(`Task ${id} needs at least one scenario in scenarios.`);
    if (mapping?.checks?.length === 0)
      missingMappings.push(`Task ${id} needs at least one named check in checks.`);
    for (const scenario of mapping?.scenarios ?? []) {
      referencedCapabilities.add(scenarioCapability(scenario, id));
    }
    tasks.set(id, { id, description: description ?? "", checked: checkbox.done, ...mapping });
  }
  for (const id of mappings.keys()) {
    if (!tasks.has(id)) {
      missingMappings.push(
        `Add a matching [${id}] checkbox to tasks.md or remove its orphaned harness-tasks mapping.`,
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
    if (visited.has(task.id)) return;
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

  for (const task of tasks) visit(task);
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
