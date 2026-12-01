import assert from "node:assert/strict";
import {
  type PolicyContext,
  type PolicyEvent,
  type PolicyObservation,
  type PolicyTaskStatus,
  projectPolicy,
  readRiskPolicy,
} from "../../src/controller/policy/routing.js";

export const context: PolicyContext = {
  runId: "run-a",
  manifestDigest: "manifest-a",
  policy: readRiskPolicy(undefined),
  tasks: [
    { id: "export", writeScope: ["src/export.ts"], checks: ["export-unit"] },
    { id: "docs", writeScope: ["docs"], checks: ["markdown"] },
    { id: "later", writeScope: ["migrations"], checks: ["migration"] },
  ],
  initialTaskIds: ["export", "docs"],
};

export function taskStatus(
  taskId: string,
  events: readonly PolicyEvent[] = [],
  inputs: PolicyContext = context,
): PolicyTaskStatus {
  const item = projectPolicy(inputs, events).tasks.find(({ id }) => id === taskId);
  assert.ok(item);
  return item;
}

export function observe(
  scope: readonly string[],
  revision = "candidate-a",
  action: PolicyObservation["action"] = "edit",
): PolicyObservation {
  return { kind: "observe", taskId: "export", scope, action, revision };
}

export function requestFor(events: readonly PolicyEvent[]): string {
  const request = taskStatus("export", events).approvalRequest;
  assert.ok(request);
  return request.key;
}
