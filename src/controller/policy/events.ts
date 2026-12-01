import { isRecord } from "../intake/openspec.js";
import { stableTaskId } from "../intake/task-mapping.js";
import { PolicyAction, type PolicyEvent, PolicyEventKind } from "./contracts.js";
import { canonicalScope } from "./policy-paths.js";

const actions = Object.values(PolicyAction);

function readText(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value ||
    value.includes("\0")
  ) {
    throw new Error(`${label} must be a non-empty string without surrounding whitespace.`);
  }
  return value;
}

function readScope(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error("Policy observation scope must be an array of paths.");
  }
  const paths: readonly unknown[] = value;
  return canonicalScope(
    paths.map((path) => readText(path, "Policy observation path")),
    "Policy observation path",
  );
}

function readAction(value: unknown): PolicyAction {
  const action = actions.find((action) => action === value);
  if (action === undefined) {
    throw new Error("Unknown policy observation action.");
  }
  return action;
}

function validateFields(value: Record<string, unknown>, fields: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (key !== "kind" && key !== "taskId" && !fields.includes(key)) {
      throw new Error(`Unknown policy event field ${JSON.stringify(key)}.`);
    }
  }
}

export function readPolicyEvent(value: unknown): PolicyEvent {
  if (!isRecord(value)) {
    throw new Error("Policy event must be an object.");
  }
  const taskId = readText(value.taskId, "Policy event taskId");
  if (!stableTaskId.test(taskId)) {
    throw new Error(`Invalid policy event task ID ${JSON.stringify(taskId)}.`);
  }

  switch (value.kind) {
    case PolicyEventKind.Observe:
      validateFields(value, ["scope", "action", "revision"]);
      return {
        kind: value.kind,
        taskId,
        scope: readScope(value.scope),
        action: readAction(value.action),
        revision: readText(value.revision, "Policy observation revision"),
      };
    case PolicyEventKind.Informational:
    case PolicyEventKind.Escalate:
      validateFields(value, ["reason"]);
      return { kind: value.kind, taskId, reason: readText(value.reason, "Policy decision reason") };
    case PolicyEventKind.Approve:
      validateFields(value, ["requestKey"]);
      return {
        kind: value.kind,
        taskId,
        requestKey: readText(value.requestKey, "Policy approval request key"),
      };
    default:
      throw new Error("Unknown policy event kind.");
  }
}
