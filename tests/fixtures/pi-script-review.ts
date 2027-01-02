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
import { requestPath } from "./pi-script-request.js";

/** Controlled deviations from the complete independent assessment of repaired B. */
export type FeatureFault = "omitted" | "duplicate" | "stale-review" | "unrelated-read";

/** Assesses actual source from the separate read, without receiving the Review conclusion. */
export function featureReply(
  { request, binding, followup, toolResult }: ScriptTurn,
  fault?: FeatureFault,
) {
  const candidate = object(request.candidate);
  assert.equal(binding.candidateDigest, candidate.digest);
  assert.equal(request.review, undefined);
  assert.ok(Array.isArray(request.checks) && request.checks.every((check) => object(check).passed));
  if (!followup) {
    const path = fault === "unrelated-read" ? "openspec/harness.json" : "src/quantity.mjs";
    return {
      delta: { tool_calls: [tool("feature_read", "read", { path })] },
      finish: "tool_calls",
    };
  }
  const read = toolResult("feature_read");
  assert.ok(read);
  const source = messageText(read);
  const scenarios = object(request.task).scenarios;
  assert.ok(Array.isArray(scenarios));
  const observations = scenarios.map((scenarioId) => {
    if (scenarioId !== missingScenario) {
      return {
        scenarioId,
        passed: source.includes("String(quantity"),
        observation: "Stored zero renders as 0",
      };
    }
    const passed = source.includes('quantity === undefined ? ""');
    const observation = passed ? "Missing renders blank" : "Missing renders zero";
    return { scenarioId, passed, observation };
  });
  if (fault === "omitted") {
    observations.pop();
  }
  if (fault === "duplicate") {
    assert.ok(observations[0]);
    observations[1] = observations[0];
  }
  if (fault === "stale-review") {
    binding = { ...binding, reviewDigest: "stale" };
  }
  return {
    delta: { content: JSON.stringify({ binding, scenarios: observations }) },
    finish: "stop",
  };
}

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
    const path = mode === "request" ? requestPath : "src/quantity.mjs";
    const calls = [tool("read_1", "read", { path })];
    if (mode !== "request") {
      calls.push(tool("denied_read", "read", { path: "../../../profile/models.json" }, 1));
    }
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
  if (mode !== "request") {
    assert.match(JSON.stringify(toolResult("denied_read")), /Path outside candidate/u);
  }
  const repaired = Boolean(object(candidate.binding).parentDigest);
  const expectedText =
    repaired || (mode === "split-proposal" && binding.taskId === "1.2")
      ? 'return quantity === undefined ? "" : String(quantity);'
      : implementationText(mode);
  assert.ok(messageText(read).includes(expectedText));
  const needsRepair =
    !repaired &&
    [
      "repair",
      "durable-repair",
      "high-repair",
      "contract-repair",
      "repair-reject",
      "new-finding",
      "stale-review",
    ].includes(mode);
  const reviewFinding = {
    scenarioId:
      repaired && mode === "new-finding"
        ? "quantity#Preserve%20zero/Stored%20zero"
        : missingScenario,
    candidateDigest: candidate.digest,
    observation: repaired
      ? "The missing quantity scenario still needs work."
      : (finding ?? 'Missing quantity renders as "0" instead of a blank cell.'),
  };
  if (repaired && mode === "new-finding") {
    reviewFinding.observation = "Recheck how the renderer preserves stored zero.";
  }
  let result: Record<string, unknown> = { binding, decision: "approved" };
  if (mode === "split-proposal" && finding && binding.taskId === "1.2") {
    result = { binding, decision: "changes_requested", finding: reviewFinding };
  } else if (needsRepair || (repaired && (mode === "repair-reject" || mode === "new-finding"))) {
    result = { binding, decision: "changes_requested", finding: reviewFinding };
  } else if (mode === "reject") {
    result = { binding, decision: "changes_requested" };
  } else if (mode === "wrong-digest") {
    result = { binding: { ...binding, candidateDigest: "0".repeat(64) }, decision: "approved" };
  } else if (repaired && mode === "stale-review") {
    result = { binding: first.review?.binding, decision: "approved" };
  }
  if (!repaired) {
    first.review = result;
  }
  return { delta: { content: JSON.stringify(result) }, finish: "stop" };
}
