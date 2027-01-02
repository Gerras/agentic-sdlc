import assert from "node:assert/strict";

export type ProviderMode =
  | "request"
  | "pilot-plan"
  | "approve"
  | "high-approve"
  | "high-repair"
  | "high-missing"
  | "design-rejected"
  | "design-stale"
  | "design-no-read"
  | "contract-request"
  | "contract-repair"
  | "isolation"
  | "implement-handoff"
  | "wrong-digest"
  | "reject"
  | "bad-edit"
  | "repair"
  | "durable-repair"
  | "correct-first"
  | "deferred-fails"
  | "stale-review"
  | "unapproved-tasks"
  | "unapproved-revision"
  | "split-proposal"
  | "repair-reject"
  | "new-finding"
  | "missing-plan"
  | "missing-check";

/** One parsed provider turn, shared by the role fixtures for prompt and tool assertions. */
export type ScriptTurn = {
  mode: ProviderMode;
  request: Record<string, unknown>;
  binding: Record<string, unknown>;
  text: string;
  messages: Record<string, unknown>[];
  followup: boolean;
  toolResult: (id: string) => Record<string, unknown> | undefined;
};

export const missingScenario = "quantity#Preserve%20blank/Missing%20quantity";

/** Keeps the first candidate and its Review evidence for Repair and stale-result probes. */
export type FirstReview = {
  candidate: unknown;
  checks: unknown;
  review: Record<string, unknown> | undefined;
};

/** Narrows controlled provider requests without relying on an application-side test binding. */
export function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  // Every field is validated where the scripted provider reads it.
  return value as Record<string, unknown>;
}

/** Reads the user text from the real OpenAI-compatible request. */
export function messageText(message: Record<string, unknown>) {
  if (typeof message.content === "string") {
    return message.content;
  }
  assert.ok(Array.isArray(message.content));
  return message.content
    .map((part: unknown) => {
      const text = object(part).text;
      assert.equal(typeof text, "string");
      return text;
    })
    .join("");
}

/** Builds one native tool call in the controlled provider's streamed wire shape. */
export function tool(id: string, name: string, args: object, index = 0) {
  return { index, id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

/** Selects implementation text for the quantity or signed-zero adopting fixture. */
export function implementationText(mode: ProviderMode) {
  switch (mode) {
    case "request":
      return ".format(Math.abs(amount) < 0.005 ? 0 : amount);";
    case "durable-repair":
    case "high-repair":
    case "high-missing":
    case "contract-repair":
    case "repair":
    case "stale-review":
    case "repair-reject":
    case "new-finding":
    case "split-proposal":
    case "deferred-fails":
      return "return String(quantity ?? 0);";
    case "correct-first":
      return 'return quantity === undefined ? "" : String(quantity);';
    case "bad-edit":
      return 'return "still wrong";';
    default:
      return "return String(quantity);";
  }
}

/** Gives the bad-edit case a real successor whose assertion still fails. */
export function repairText(mode: ProviderMode) {
  return mode === "bad-edit"
    ? 'return "still unverified";'
    : 'return quantity === undefined ? "" : String(quantity);';
}

/** Identifies the fresh role from the production prompt's declared purpose. */
export function promptRole(text: string) {
  if (text.startsWith("Assess the integrated feature")) {
    return "feature";
  }
  if (text.startsWith("Assess this task's architecture")) {
    return "architecture";
  }
  if (text.startsWith("Plan")) {
    return "plan";
  }
  if (text.startsWith("Independently review")) {
    return "review";
  }
  if (text.startsWith("Repair")) {
    return "repair";
  }
  return "implement";
}

/** Checks the exact predecessor handed to Repair by either production trigger. */
export function assertRepairPrompt(
  request: Record<string, unknown>,
  binding: Record<string, unknown>,
  first: FirstReview,
) {
  if (first.review) {
    assert.deepEqual(request.reviewedCandidate, first.candidate);
    assert.deepEqual(request.checks, first.checks);
    const review = object(request.review);
    assert.deepEqual(review.binding, first.review.binding);
    assert.deepEqual(review.finding, first.review.finding);
    assert.equal(binding.parentDigest, object(first.candidate).digest);
    return;
  }
  const candidate = object(request.failedCandidate);
  const cause = object(request.repairCause);
  assert.equal(cause.kind, "check_failure");
  assert.equal(binding.repairCauseDigest, cause.digest);
  assert.equal(binding.parentDigest, candidate.digest);
  assert.equal(request.review, undefined);
  assert.ok(Array.isArray(request.failedChecks) && request.failedChecks.length > 0);
}

/** Verifies the bounded missing-wait diagnostic sent through actual Codex SSE. */
export function assertFailedPilotRepair(
  request: Record<string, unknown>,
  binding: Record<string, unknown>,
) {
  const candidate = object(request.failedCandidate);
  assert.equal(binding.parentDigest, candidate.digest);
  assert.equal(request.review, undefined);
  assert.equal(object(request.repairCause).kind, "check_failure");
  assert.ok(Array.isArray(request.failedChecks));
  const check = object(request.failedChecks[0]);
  assert.equal(check.check, "repair-approval-help");
  assert.ok(Array.isArray(check.assertions));
  assert.partialDeepStrictEqual(object(check.assertions[0]), {
    operator: "match",
    expectedMatch: "/\\bwait\\w*\\b/iu",
    testOrdinal: 1,
  });
  assert.doesNotMatch(
    JSON.stringify([request.failedChecks, request.checks]),
    /CLI help explains|TAP version|ERR_ASSERTION|stdout|stderr|actual/u,
  );
}
