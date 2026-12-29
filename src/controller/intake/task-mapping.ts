export const mappingFields = ["dependsOn", "scenarios", "writeScope", "checks"] as const;
export const taskMappingFence = "harness-tasks";

type MappingField = (typeof mappingFields)[number];

export type TaskMapping = Partial<Record<MappingField, readonly string[]>>;

export const stableTaskId = /^[A-Za-z0-9]+(?:[_.-][A-Za-z0-9]+)*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates task references before either a committed mapping or a proposal can use them. */
export function readMappingField(field: MappingField, value: unknown, taskId: string): string[] {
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
      if (typeof key !== "string" || object === undefined) {
        continue;
      }
      if (object.keys.has(key)) {
        const context =
          object.parentKey === undefined ? taskMappingFence : `Task ${object.parentKey}`;
        throw new Error(`${context} has duplicate key ${JSON.stringify(key)}.`);
      }
      object.keys.add(key);
      lastKey = key;
    }
  }
}

export function parseMappings(lines: string[], line: number): Map<string, TaskMapping> {
  const source = lines.join("\n");
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(`Invalid ${taskMappingFence} JSON at tasks.md line ${line}.`, { cause: error });
  }
  if (!isRecord(parsed)) {
    throw new Error(
      `The ${taskMappingFence} block at tasks.md line ${line} must be an object keyed by task ID.`,
    );
  }
  rejectDuplicateMappingKeys(source);

  const mappings = new Map<string, TaskMapping>();
  for (const [id, raw] of Object.entries(parsed)) {
    if (!stableTaskId.test(id) || !isRecord(raw)) {
      throw new Error(
        `Invalid ${taskMappingFence} mapping for task ${JSON.stringify(id)}. Use a stable task ID and an object.`,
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
    for (const scope of mapping.writeScope ?? []) {
      validateScope(scope, id);
    }
    mappings.set(id, mapping);
  }
  return mappings;
}
