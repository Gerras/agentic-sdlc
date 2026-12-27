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
    binding,
    scenarios: task.scenarios,
    writeScope: task.writeScope,
    checks: mode === "missing-check" ? [] : task.checks,
    steps: ["Adjust the quantity formatter and preserve the approved scenarios."],
  };
  if (mode === "pilot-plan") {
    result.steps = ["Add the specified help guidance and preserve existing usage and examples."];
  }
  if (request.replan) {
    result.steps = [
      "Trace the stored zero case on B and verify the missing-value behavior independently.",
    ];
  }
  return {
    delta: {
      content: JSON.stringify(mode === "missing-plan" ? { ...result, binding: undefined } : result),
    },
    finish: "stop",
  };
}
