import assert from "node:assert/strict";
import {
  type FirstReview,
  implementationText,
  messageText,
  missingScenario,
  object,
  type ScriptTurn,
  tool,
} from "./pi-script-input.js";

/** Checks both turns against the candidate and serves a read-only Review with optional denial probes. */
export function reviewReply(turn: ScriptTurn, first: FirstReview, finding?: string) {
  const { mode, request, binding, text, messages, followup, toolResult } = turn;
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
  if (!first.candidate) {
    first.candidate = candidate;
    first.checks = request.checks;
  }

  if (!followup) {
    const calls = [tool("read_1", "read", { path: "src/quantity.mjs" })];
    calls.push(tool("denied_read", "read", { path: "../../../profile/models.json" }, 1));
    if (mode === "isolation") {
      calls.push(
        tool("review_write", "write", { path: "src/quantity.mjs", content: "bad" }, 2),
        tool("review_bash", "bash", { command: "echo forbidden" }, 3),
        tool("review_secret", "read", { path: "../../../profile/secret.txt" }, 4),
      );
    }

    return { delta: { tool_calls: calls }, finish: "tool_calls" };
  }
  const read = toolResult("read_1");
  assert.ok(read);
  assert.ok(!JSON.stringify(messages).includes("synthetic-key"));
  assert.match(JSON.stringify(toolResult("denied_read")), /Path outside candidate/u);
  const repaired = Boolean(object(candidate.binding).parentDigest);
  const expectedText = repaired
    ? 'return quantity === undefined ? "" : String(quantity);'
    : implementationText(mode);
  assert.ok(messageText(read).includes(expectedText));
  const needsRepair =
    !repaired &&
    [
      "repair",
      "durable-repair",
      "repair-reject",
      "new-finding",
      "stale-review",
      "wrong-finding",
    ].includes(mode);
  const reviewFinding = {
    scenarioId:
      repaired && mode === "new-finding"
        ? "quantity#Preserve%20zero/Stored%20zero"
        : missingScenario,
    candidateDigest: mode === "wrong-finding" ? "0".repeat(64) : candidate.digest,
    observation: repaired
      ? "The missing quantity scenario still needs work."
      : (finding ?? 'Missing quantity renders as "0" instead of a blank cell.'),
  };
  if (repaired && mode === "new-finding") {
    reviewFinding.observation = "Recheck how the renderer preserves stored zero.";
  }
  let result: Record<string, unknown> = { binding, decision: "approved" };
  if (needsRepair || (repaired && (mode === "repair-reject" || mode === "new-finding"))) {
    result = { binding, decision: "changes_requested", finding: reviewFinding };
  } else if (mode === "reject") {
    result = { binding, decision: "changes_requested" };
  } else if (mode === "wrong-digest") {
    result = { binding: { ...binding, candidateDigest: "0".repeat(64) }, decision: "approved" };
  } else if (mode === "missing-review-binding") {
    result = { binding: { ...binding, checkDigest: undefined }, decision: "approved" };
  } else if (repaired && mode === "stale-review") {
    result = { binding: first.review?.binding, decision: "approved" };
  }
  if (!repaired) {
    first.review = result;
  }
  return { delta: { content: JSON.stringify(result) }, finish: "stop" };
}
