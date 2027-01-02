import assert from "node:assert/strict";
import { messageText, object, tool } from "./pi-script-input.js";

export const amountQuestion = [
  "What actual and expected amount do you see?",
  "Please include the screen and the number before rounding.",
  "For example, do you see a minus sign for an amount that rounds to zero,",
  "or do you see the wrong sign for a nonzero amount?",
].join(" ");
export const requestPath = "app/src/amount.ts";
export const requestSteps = ["Normalize the displayed zero before adding its sign."];

/** Supplies literal examples only when the controlled request explicitly asks for them. */
function proposedProbe(request: string) {
  const passing = { args: [-1.01], expected: "-$1.01" };
  const cases = request.includes("Already passes.")
    ? [passing]
    : [
        { args: [{ negativeZero: true }], expected: "$0.00" },
        { args: [-0.001], expected: "$0.00" },
        passing,
        { args: [], expected: "" },
      ];
  return { file: requestPath, exportName: "formatAmount", cases };
}

/** Asks for a reproduction before inferring signed zero from the developer's answer. */
export function requestReply(tools: unknown[], messages: Record<string, unknown>[], text: string) {
  assert.deepEqual(tools.map((item) => object(object(item).function).name).sort(), [
    "find",
    "read",
  ]);
  const path = requestPath;
  const req = object(JSON.parse(text));
  const previous = req.previous;
  assert.ok(Array.isArray(previous));
  const calls = messages.filter((entry) => entry.role === "tool");
  const [found, read] = calls;
  if (!found) {
    return {
      delta: { tool_calls: [tool("find_1", "find", { pattern: "**/*.ts", path: "." })] },
      finish: "tool_calls",
    };
  }
  assert.match(messageText(found), /app\/src\/amount.ts/u);
  assert.doesNotMatch(messageText(found), /sibling|credentials|local.ts/u);
  if (!read) {
    return { delta: { tool_calls: [tool("read_1", "read", { path })] }, finish: "tool_calls" };
  }
  assert.match(messageText(read), /formatAmount/u);
  if (previous.length === 0) {
    return {
      delta: {
        content: JSON.stringify({
          kind: "question",
          question: amountQuestion,
        }),
      },
      finish: "stop",
    };
  }
  assert.match(JSON.stringify(previous), /-\$0.00/u);
  const { request } = req;
  assert.ok(typeof request === "string");
  const draft = {
    ...(request.includes("Use examples.") && { probe: proposedProbe(request) }),
    kind: "draft",
    change: "fix-amount-display",
    summary: "Normalize signed zero when formatting currency.",
    expected: "Display $0.00.",
    assumptions: "The stored value must stay unchanged.",
    risk: "Only change display logic.",
    files: [path],
    evidence: [path],
    steps: requestSteps,
    when: "A negative amount rounds to zero cents",
    regression: [
      "Check both the formatted value and the original amount before and after rounding.",
      "Preserve the sign of real debts and credits.",
      "Expect $0.00 for -0.001, keep -$1.01 for -1.01 and leave missing values blank.",
    ].join(" "),
  };
  return { delta: { content: JSON.stringify(draft) }, finish: "stop" };
}
