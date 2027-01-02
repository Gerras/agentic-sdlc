import assert from "node:assert/strict";
import { messageText, object, type ScriptTurn, tool } from "./pi-script-input.js";
import { requestPath, requestSteps } from "./pi-script-request.js";

/** Reviews the supplied quantity design using a native source read and an exact binding. */
export function architectureReply({ mode, request, binding, followup, toolResult }: ScriptTurn) {
  assert.match(String(request.proposal), /Render the stored quantity/u);
  assert.match(String(request.design), /Return the string form/u);
  if (!followup && mode !== "design-no-read") {
    const read = tool("design_read", "read", { path: "src/quantity.mjs" });
    return { delta: { tool_calls: [read] }, finish: "tool_calls" };
  }
  if (followup) {
    assert.ok(toolResult("design_read"));
  }
  const result = {
    binding: mode === "design-stale" ? { ...binding, requirementsDigest: "stale" } : binding,
    decision: mode === "design-rejected" ? "changes_requested" : "approved",
    observation: "The formatter can preserve zero without changing its callers.",
  };
  return { delta: { content: JSON.stringify(result) }, finish: "stop" };
}

/** Requests the permitted read and returns the approved task mapping or its scripted fault. */
export function planReply({ mode, request, binding, followup, toolResult }: ScriptTurn) {
  if (!followup) {
    const source = mode === "request" ? requestPath : "src/quantity.mjs";
    const read = tool("plan_read", "read", {
      path: mode === "pilot-plan" ? "v2/cli.ts" : source,
    });
    const calls = [read];
    if (mode === "request") {
      calls.push(tool("denied_credentials", "read", { path: "app/credentials.ts" }, 1));
    }
    return { delta: { tool_calls: calls }, finish: "tool_calls" };
  }
  assert.ok(toolResult("plan_read"));
  const task = object(request.task);
  const proposesGraph =
    mode === "unapproved-tasks" || (mode === "unapproved-revision" && Boolean(request.replan));
  const result = {
    binding,
    ...(proposesGraph && { tasks: [task, { ...task, id: "1.2", dependsOn: ["1.2"] }] }),
    scenarios: task.scenarios,
    writeScope: task.writeScope,
    checks: mode === "missing-check" ? [] : task.checks,
    steps: ["Adjust the quantity formatter and preserve the approved scenarios."],
  };
  if (mode === "request") {
    const denied = toolResult("denied_credentials");
    assert.ok(denied);
    assert.match(messageText(denied), /outside the approved read scope/u);
    assert.doesNotMatch(messageText(denied), /private/u);
    assert.deepEqual(task.writeScope, [requestPath]);
    assert.ok(Array.isArray(request.approvedSteps));
    assert.deepEqual(request.approvedSteps, requestSteps);
    result.steps = request.approvedSteps;
  }
  if (mode === "pilot-plan") {
    result.steps = ["Add the specified help guidance and preserve existing usage and examples."];
  }
  if (request.replan) {
    result.steps = [
      "Trace the stored zero case on B and verify the missing-value behavior independently.",
    ];
  }
  if (mode === "split-proposal" && request.replan) {
    const parent = object(object(request.replan).previousPlan);
    assert.ok(Array.isArray(task.scenarios) && Array.isArray(task.checks));
    const revision = {
      parentInvocationId: object(parent.binding).invocationId,
      parentPlanDigest: parent.digest,
      prerequisite: { scenarios: [task.scenarios[0]], checks: [task.checks[0]] },
      child: {
        id: "1.2",
        sourceTaskId: task.id,
        dependsOn: [task.id],
        scenarios: [task.scenarios[1]],
        checks: [task.checks[1]],
        writeScope: task.writeScope,
        steps: ["Render a missing quantity as a blank cell."],
      },
    };
    return {
      delta: { content: JSON.stringify({ ...result, steps: ["Preserve stored zero."], revision }) },
      finish: "stop",
    };
  }
  return {
    delta: {
      content: JSON.stringify(mode === "missing-plan" ? { ...result, binding: undefined } : result),
    },
    finish: "stop",
  };
}
