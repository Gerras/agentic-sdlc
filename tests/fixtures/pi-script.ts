import assert from "node:assert/strict";
import {
  implementationText,
  messageText,
  missingScenario,
  object,
  type ProviderMode,
  promptRole,
  tool,
} from "./pi-script-input.js";

export { missingScenario, type ProviderMode };

/** Remembers actual provider requests and optionally supplies a synthetic finding observation. */
export function deliveryScript(mode: ProviderMode, metadata: readonly object[], finding?: string) {
  let plan: unknown;
  let firstReview: Record<string, unknown> | undefined;
  let firstCandidate: unknown;
  let firstChecks: unknown;
  let originalImplementation: unknown;
  return (data: Record<string, unknown>) => {
    assert.ok(Array.isArray(data.messages) && Array.isArray(data.tools));
    const messages = data.messages.map(object);
    const users = messages.filter((message) => message.role === "user");
    assert.equal(users.length, 1);
    const user = users[0];
    assert.ok(user);
    const text = messageText(user);
    const newline = text.indexOf("\n");
    assert.ok(newline > 0);
    const request = object(JSON.parse(text.slice(newline + 1)));
    const binding = object(request.binding);
    const role = promptRole(text);
    if (mode === "pilot-plan") {
      assert.equal(role, "plan", "The pilot qualification must stop before Implement");
    }
    const readOnly = role === "plan" || role === "review";
    assert.deepEqual(
      data.tools.map((value: unknown) => object(object(value).function).name).sort(),
      readOnly ? ["read"] : ["edit", "read", "write"],
    );
    const followup = messages.some((message) => message.role === "tool");
    const toolResult = (id: string) => messages.find((message) => message.tool_call_id === id);
    if (role !== "plan") {
      assert.ok(request.plan);
      if (plan) {
        assert.deepEqual(request.plan, plan);
      } else {
        plan = request.plan;
      }
    }
    if (role === "review") {
      const candidate = object(request.candidate);
      assert.match(String(candidate.diff), /diff --git/u);
      assert.equal(binding.candidateDigest, candidate.digest);
      assert.ok(Array.isArray(request.checks) && request.checks.length > 0);
      for (const check of request.checks.map(object)) {
        assert.equal(check.digest, candidate.digest);
        assert.equal(check.passed, true);
        assert.match(String(check.stdout), /TAP version 13/u);
      }
      assert.ok(!text.includes("IMPLEMENTER_PRIVATE_SENTINEL"));
      if (!firstCandidate) {
        firstCandidate = candidate;
        firstChecks = request.checks;
      }
    }
    if (role === "repair") {
      assert.deepEqual(request.reviewedCandidate, firstCandidate);
      assert.deepEqual(request.checks, firstChecks);
      const review = object(request.review);
      assert.deepEqual(review.binding, firstReview?.binding);
      assert.deepEqual(review.finding, firstReview?.finding);
      assert.equal(binding.parentDigest, object(firstCandidate).digest);
    }

    if (!followup) {
      if (readOnly) {
        const calls = [
          tool(role === "plan" ? "plan_read" : "read_1", "read", {
            path: mode === "pilot-plan" ? "v2/cli.ts" : "src/quantity.mjs",
          }),
        ];
        if (role === "review") {
          calls.push(tool("denied_read", "read", { path: "../../../profile/models.json" }, 1));
          if (mode === "isolation") {
            calls.push(
              tool("review_write", "write", { path: "src/quantity.mjs", content: "bad" }, 2),
              tool("review_bash", "bash", { command: "echo forbidden" }, 3),
              tool("review_secret", "read", { path: "../../../profile/secret.txt" }, 4),
            );
          }
        }
        return { delta: { tool_calls: calls }, finish: "tool_calls" };
      }
      const durableEffect = role === "repair" && mode === "durable-repair";
      const initialHandoff = role === "implement" && mode === "implement-handoff";
      if (initialHandoff) {
        originalImplementation ??= binding.invocationId;
      }
      const initialMarker =
        binding.invocationId === originalImplementation ? "retired-effect" : "current-effect";
      const args = {
        path: "src/quantity.mjs",
        edits: [
          {
            oldText: role === "repair" ? "return String(quantity ?? 0);" : 'return "wrong";',
            newText:
              role === "repair"
                ? 'return quantity === undefined ? "" : String(quantity);'
                : implementationText(mode),
          },
        ],
      };
      return {
        delta: {
          tool_calls: [
            ...(initialHandoff
              ? [
                  tool("initial_marker", "edit", {
                    path: "src/quantity.mjs",
                    edits: [
                      {
                        oldText: "export function formatQuantity(quantity) {",
                        newText: `export function formatQuantity(quantity) { /* ${initialMarker} */`,
                      },
                    ],
                  }),
                ]
              : []),
            ...(durableEffect
              ? [
                  tool("repair_edit", "edit", {
                    path: "src/quantity.mjs",
                    edits: [
                      {
                        oldText: "export function formatQuantity(quantity) {",
                        newText: "export function formatQuantity(quantity) { /* repair-effect */",
                      },
                    ],
                  }),
                  tool("repair_fix", "edit", args, 1),
                ]
              : [
                  tool(
                    role === "repair" ? "repair_edit" : "edit_1",
                    "edit",
                    args,
                    initialHandoff ? 1 : 0,
                  ),
                ]),
            tool(
              "denied_write",
              "write",
              { path: "checks/quantity.test.mjs", content: "throw new Error();" },
              durableEffect || initialHandoff ? 2 : 1,
            ),
            ...(Array.isArray(object(request.task).checks) &&
            (object(request.task).checks as unknown[]).includes("blank")
              ? [
                  tool(
                    "denied_blank",
                    "write",
                    { path: "checks/blank.test.mjs", content: "throw new Error();" },
                    durableEffect ? 3 : 2,
                  ),
                ]
              : []),
            ...(mode === "isolation"
              ? [
                  tool("writer_secret", "read", { path: "../../../profile/secret.txt" }, 2),
                  tool("writer_bash", "bash", { command: "echo forbidden" }, 3),
                  tool("writer_settings", "write", { path: ".pi/settings.json", content: "{}" }, 4),
                ]
              : []),
            ...metadata,
          ],
        },
        finish: "tool_calls",
      };
    }

    if (role === "plan") {
      assert.ok(toolResult("plan_read"));
      const task = object(request.task);
      const result = {
        binding:
          mode === "wrong-plan" ? { ...binding, requirementsDigest: "0".repeat(64) } : binding,
        scenarios: task.scenarios,
        writeScope: task.writeScope,
        checks: mode === "missing-check" ? [] : task.checks,
        steps: [
          mode === "pilot-plan"
            ? "Add the specified worked resume command to help and preserve both usage lines."
            : "Adjust the quantity formatter and preserve the approved scenarios.",
        ],
      };
      return {
        delta: {
          content: JSON.stringify(
            mode === "missing-plan" ? { ...result, binding: undefined } : result,
          ),
        },
        finish: "stop",
      };
    }
    if (role === "review") {
      const read = toolResult("read_1");
      assert.ok(read);
      assert.ok(!JSON.stringify(messages).includes("synthetic-key"));
      assert.match(JSON.stringify(toolResult("denied_read")), /Path outside candidate/u);
      const candidate = object(request.candidate);
      const repaired = Boolean(object(candidate.binding).parentDigest);
      const expectedText = repaired
        ? 'return quantity === undefined ? "" : String(quantity);'
        : implementationText(mode);
      assert.ok(messageText(read).includes(expectedText));
      const needsRepair =
        !repaired &&
        ["repair", "durable-repair", "repair-reject", "stale-review", "wrong-finding"].includes(
          mode,
        );
      const reviewFinding = {
        scenarioId: missingScenario,
        candidateDigest: mode === "wrong-finding" ? "0".repeat(64) : candidate.digest,
        observation: finding ?? 'Missing quantity renders as "0" instead of a blank cell.',
      };
      let result: Record<string, unknown> = { binding, decision: "approved" };
      if (needsRepair || (repaired && mode === "repair-reject")) {
        result = { binding, decision: "changes_requested", finding: reviewFinding };
      } else if (mode === "reject") {
        result = { binding, decision: "changes_requested" };
      } else if (mode === "wrong-digest") {
        result = { binding: { ...binding, candidateDigest: "0".repeat(64) }, decision: "approved" };
      } else if (mode === "missing-review-binding") {
        result = { binding: { ...binding, checkDigest: undefined }, decision: "approved" };
      } else if (repaired && mode === "stale-review") {
        result = { binding: firstReview?.binding, decision: "approved" };
      }
      if (!repaired) {
        firstReview = result;
      }
      return { delta: { content: JSON.stringify(result) }, finish: "stop" };
    }
    return { delta: { content: "IMPLEMENTER_PRIVATE_SENTINEL" }, finish: "stop" };
  };
}
