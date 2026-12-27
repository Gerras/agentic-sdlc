import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { artifactDigest } from "../v2/bindings.js";
import type { report } from "../v2/durable-report.js";
import { reproducePatch } from "./fixtures/pi-evidence.js";
import { recoveryProject } from "./fixtures/pi-recovery.js";
import { missingScenario } from "./fixtures/pi-script.js";
import { launch } from "./fixtures/pi-start.js";

/** Reads the production report for tests that assert its nested evidence and role bindings. */
function reportOf(stdout: string) {
  const value: unknown = JSON.parse(stdout);
  assert.ok(
    value &&
      typeof value === "object" &&
      "attempts" in value &&
      Array.isArray(value.attempts) &&
      "plan" in value,
  );
  // The tests check the observed wire fields below against the actual role and Git evidence.
  return value as ReturnType<typeof report>;
}

test("production Pi Plan, A review finding, one Repair and fresh B review verify zero and blank", async (context) => {
  const { target, provider, result } = await launch(context, "repair", true);
  assert.ok(!("code" in result), result.stderr || result.stdout);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "accepted");
  assert.equal(report.repairs, 1);
  assert.equal(report.attempts.length, 2);
  const [a, b] = report.attempts;
  assert.ok(a?.review?.result && b?.review?.result);
  assert.ok(report.plan);
  const plan = report.plan.accepted;
  const { digest: planDigest, ...planBytes } = plan;
  assert.equal(artifactDigest(planBytes), planDigest);
  assert.equal(plan.binding.requirementsDigest, report.requirementsDigest);
  assert.equal(plan.binding.invocationId, report.plan.receipt.invocationId);
  assert.deepEqual(plan.checks, ["quantity", "blank"]);
  assert.deepEqual(
    a.checks.map((check) => [check.name, check.passed]),
    [["quantity", true]],
  );
  assert.deepEqual(
    b.checks.map((check) => [check.name, check.passed]),
    [
      ["quantity", true],
      ["blank", true],
    ],
  );
  assert.notEqual(a.candidate.digest, b.candidate.digest);
  assert.notEqual(a.root, b.root);
  assert.equal(b.candidate.binding.parentDigest, a.candidate.digest);
  assert.equal(b.candidate.binding.parentInvocationId, a.candidate.binding.invocationId);
  assert.equal(b.candidate.binding.reviewInvocationId, a.review.binding.invocationId);
  assert.equal(b.candidate.binding.reviewDigest, a.review.result.digest);
  assert.equal(a.review?.result?.decision, "changes_requested");
  assert.equal(a.review.result.finding.scenarioId, missingScenario);
  assert.equal(a.review.result.finding.candidateDigest, a.candidate.digest);
  assert.equal(b.review?.result?.decision, "approved");
  assert.equal(a.review?.binding.checkDigest, artifactDigest(a.checks));
  assert.equal(b.review?.binding.checkDigest, artifactDigest(b.checks));
  assert.equal(a.review?.binding.candidateDigest, a.candidate.digest);
  assert.equal(b.review?.binding.candidateDigest, b.candidate.digest);
  assert.equal(a.review?.binding.planInvocationId, plan.binding.invocationId);
  assert.equal(b.review?.binding.planDigest, planDigest);
  for (const attempt of [a, b]) {
    assert.equal(attempt.candidate.binding.invocationId, attempt.implementation.invocationId);
    for (const check of attempt.checks) {
      assert.equal(check.binding.candidateInvocationId, attempt.candidate.binding.invocationId);
      assert.equal(check.binding.planDigest, planDigest);
      assert.equal(check.binding.planInvocationId, plan.binding.invocationId);
      assert.equal(check.digest, attempt.candidate.digest);
      assert.equal(check.exitCode, 0);
      assert.match(check.stdout, /# tests 1\r?\n# suites 0\r?\n# pass 1/u);
    }
    assert.equal(readFileSync(attempt.patchPath, "utf8"), attempt.candidate.diff);
    reproducePatch(
      target.project,
      target.base,
      attempt,
      join(dirname(target.project), attempt === a ? "verify-a" : "verify-b"),
    );
    assert.ok(
      attempt.implementation.toolEvents.some(
        (event) => event.callId === "denied_blank" && event.error,
      ),
    );
  }
  assert.equal(report.patchPath, b.patchPath);
  assert.match(
    readFileSync(join(a.root, "src/quantity.mjs"), "utf8"),
    /return String\(quantity \?\? 0\)/u,
  );
  assert.match(
    readFileSync(join(b.root, "src/quantity.mjs"), "utf8"),
    /quantity === undefined \? ""/u,
  );
  assert.match(a.candidate.diff, /quantity \?\? 0/u);
  assert.match(b.candidate.diff, /quantity === undefined/u);

  const roles = [
    report.plan.receipt,
    a.implementation,
    a.review.receipt,
    b.implementation,
    b.review.receipt,
  ];
  assert.deepEqual(
    roles.map((role) => role.role),
    ["planner", "implementer", "reviewer", "repair", "reviewer"],
  );
  assert.equal(new Set(roles.map((role) => role.sessionId)).size, 5);
  assert.ok(roles.every((role) => role.initialMessages === 0 && role.sdk === "1.7.0"));
  assert.deepEqual(report.plan.receipt.tools, ["read"]);
  assert.deepEqual(a.review.receipt.tools, ["read"]);
  assert.deepEqual(b.review.receipt.tools, ["read"]);
  assert.ok(a.review.receipt.toolEvents.some((event) => event.name === "read" && !event.error));
  assert.ok(b.review.receipt.toolEvents.some((event) => event.name === "read" && !event.error));
  assert.ok(b.implementation.toolEvents.some((event) => event.name === "edit" && !event.error));
  assert.equal(provider.requests.length, 10);
});

for (const mode of ["correct-first", "deferred-fails"] as const) {
  test(`production correct-first path requires all deferred checks: ${mode}`, async (context) => {
    const { result, provider } = await launch(context, mode, true);
    const report = reportOf(result.stdout);
    assert.equal(report.status, mode === "correct-first" ? "accepted" : "unverified");
    assert.equal("code" in result, mode === "deferred-fails");
    assert.equal(report.repairs, 0);
    const a = report.attempts[0];
    assert.ok(a?.review?.result);
    assert.equal(a.review.result.decision, "approved");
    assert.deepEqual(
      a.review.checks.map((check) => check.name),
      ["quantity"],
    );
    assert.deepEqual(
      a.checks.map((check) => [check.name, check.passed]),
      [
        ["quantity", true],
        ["blank", mode === "correct-first"],
      ],
    );
    assert.ok(a.checks.every((check) => check.digest === a.candidate.digest));
    assert.equal(provider.requests.length, 6);
  });
}

for (const mode of [
  "stale-review",
  "repair-reject",
  "wrong-finding",
  "missing-review-binding",
] as const) {
  test(`production review refuses invalid or exhausted disposition: ${mode}`, async (context) => {
    const { result, provider } = await launch(context, mode, true);
    assert.equal("code" in result && result.code, 1);
    const report = reportOf(result.stdout);
    assert.equal(report.status, "unverified");
    const repaired = mode === "stale-review" || mode === "repair-reject";
    assert.equal(report.repairs, repaired ? 1 : 0);
    assert.equal(provider.requests.length, repaired ? 10 : 6);
    const last = report.attempts.at(-1);
    assert.ok(last?.review);
    if (mode === "repair-reject") {
      assert.equal(last.review.result?.decision, "changes_requested");
      const first = report.attempts[0]?.review?.result;
      const second = last.review.result;
      assert.ok(
        first?.decision === "changes_requested" && second?.decision === "changes_requested",
      );
      assert.notEqual(first.finding.observation, second.finding.observation);
      assert.deepEqual(report.repeatedFailure, {
        kind: "review_rejection",
        scenarioId: first.finding.scenarioId,
      });
      assert.match(report.reason ?? "", /same scenario again.*One repair spent.*Developer/u);
      assert.equal(report.reviewHandoff?.scenarioId, first.finding.scenarioId);
      assert.equal(report.reviewHandoff?.reason, report.reason);
    } else {
      assert.equal(report.reviewHandoff, undefined);
      assert.equal(report.repeatedFailure, undefined);
      assert.match(last.review.error ?? "", /Incompatible|Missing or incompatible/u);
    }
    assert.ok(last.checks.every((check) => check.passed));
  });
}

test("a new finding on B hands both attempts to the developer without another repair", async (t) => {
  const run = await recoveryProject(t, "new-finding", undefined, {
    preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
    env: { PI_TEST_STDOUT_TTY: "1" },
    maximumSubmissions: 14,
  });
  const result = await run.startRun().done;
  assert.equal(result.code, 1);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.status, "unverified");
  assert.equal(summary.responsible, "developer");
  assert.match(summary.remainingWork, /Resolve B's finding.*fresh approval/u);
  assert.match(result.stderr, /Review rejected candidate B.*One repair spent/u);
  const path = join(run.target.state, summary.report);
  const bytes = readFileSync(path, "utf8");
  const report = reportOf(bytes);
  const [a, b] = report.attempts;
  assert.ok(a && b);
  assert.ok(b.checks.every((check) => check.passed));
  const first = a.review?.result;
  const second = b.review?.result;
  assert.ok(first?.decision === "changes_requested" && second?.decision === "changes_requested");
  assert.notEqual(first.finding.scenarioId, second.finding.scenarioId);
  assert.equal(report.repeatedFailure, undefined);
  assert.equal(report.reviewHandoff?.scenarioId, second.finding.scenarioId);
  assert.equal(report.reviewHandoff?.candidateDigest, b.candidate.digest);
  assert.ok(
    result.stderr.includes(
      `Review B finding: Stored zero on candidate ${b.candidate.digest.slice(0, 12)}`,
    ),
  );
  assert.match(result.stderr, /Review finding: Missing quantity/u);
  assert.equal(report.reviewHandoff?.reason, report.reason);
  assert.equal(report.repairs, 1);
  assert.equal(report.budget.remaining, 4);
  assert.equal(summary.nextAction, report.reason);
  assert.ok(!(result.stdout + result.stderr).includes(second.finding.observation));
  assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
  assert.equal(readFileSync(path, "utf8"), bytes);
  assert.equal(run.provider.arrivals.length, 10);
});

for (const mode of ["missing-plan", "wrong-plan", "missing-check"] as const) {
  test(`production rejects an incomplete or incompatible Plan before Implement: ${mode}`, async (context) => {
    const { result, provider } = await launch(context, mode, true);
    assert.equal("code" in result && result.code, 1);
    assert.match(result.stderr, /Missing Plan binding|Incompatible Plan/u);
    assert.equal(provider.requests.length, 2);
  });
}

test("production validates every mapped check profile before Plan dispatch", async (context) => {
  const { result, provider } = await launch(context, "repair", true, false, "missing-profile");
  assert.equal("code" in result && result.code, 1);
  assert.match(result.stderr, /Missing named check profile: blank/u);
  assert.equal(provider.requests.length, 0);
});
