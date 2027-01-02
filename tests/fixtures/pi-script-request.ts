import assert from "node:assert/strict";
import { messageText, object, tool } from "./pi-script-input.js";

/** Asks for a reproduction before inferring signed zero from the developer's answer. */
export function requestReply(tools: unknown[], messages: Record<string, unknown>[], text: string) {
  assert.deepEqual(tools.map((item) => object(object(item).function).name).sort(), [
    "find",
    "read",
  ]);
  const path = "app/src/amount.ts";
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
          question: "What actual and expected amount do you see?",
        }),
      },
      finish: "stop",
    };
  }
  assert.match(JSON.stringify(previous), /-\$0.00/u);
  const draft = {
    kind: "draft",
    change: "fix-amount-display",
    summary: "Normalize signed zero when formatting currency.",
    expected: "Display $0.00.",
    assumptions: "The stored value must stay unchanged.",
    risk: "Only change display logic.",
    files: [path],
    evidence: [path],
    steps: ["Normalize the displayed zero before adding its sign."],
    when: "A negative amount rounds to zero cents",
    regression: "Expect $0.00 for -0.001, keep -$1.01 for -1.01 and leave missing values blank.",
  };
  return { delta: { content: JSON.stringify(draft) }, finish: "stop" };
}
