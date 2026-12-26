import assert from "node:assert/strict";
import { object, type ScriptTurn, tool } from "./pi-script-input.js";

/** Requests the permitted read and returns the approved task mapping or its scripted fault. */
export function planReply({ mode, request, binding, followup, toolResult }: ScriptTurn) {
  if (!followup) {
    const read = tool("plan_read", "read", {
      path: mode === "pilot-plan" ? "v2/cli.ts" : "src/quantity.mjs",
    });
    return { delta: { tool_calls: [read] }, finish: "tool_calls" };
  }
  assert.ok(toolResult("plan_read"));
  const task = object(request.task);
  const result = {
    binding: mode === "wrong-plan" ? { ...binding, requirementsDigest: "0".repeat(64) } : binding,
    scenarios: task.scenarios,
    writeScope: task.writeScope,
    checks: mode === "missing-check" ? [] : task.checks,
    steps: [
      mode === "pilot-plan"
        ? "Add the specified help guidance and preserve existing usage and examples."
        : "Adjust the quantity formatter and preserve the approved scenarios.",
    ],
  };
  return {
    delta: {
      content: JSON.stringify(mode === "missing-plan" ? { ...result, binding: undefined } : result),
    },
    finish: "stop",
  };
}
