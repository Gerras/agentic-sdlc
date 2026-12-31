import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("a new delivery consumes the original Plan and its spend without running another planner", async (t) => {
  const run = await recoveryProject(t, "approve");
  const args = ["--project", run.target.project, "--change", change, "--max-submissions", "6"];
  const initial = await run.launch([...args, "--workflow", "plan"]).done;
  assert.equal(initial.code, 0, initial.stderr);
  const saved = reportOf(initial.stdout);
  assert.ok(saved.plan);
  const start = [...args, "--from-plan", saved.runId, "--request-key", "delivery"];
  const delivered = await run.launch(start).done;
  assert.equal(delivered.code, 0, delivered.stderr);
  const final = reportOf(delivered.stdout);
  assert.equal(final.status, "accepted");
  assert.notEqual(final.runId, saved.runId);
  assert.deepEqual(final.plan, saved.plan);
  assert.equal(final.planSource?.runId, saved.runId);
  assert.equal(final.planSource?.workflowTask, saved.workflowTask);
  assert.deepEqual(final.inheritedBudget, saved.budget);
  assert.deepEqual(final.budget.reservations.slice(0, 2), saved.budget.reservations);
  assert.equal(final.budget.remaining, 0);
  assert.equal(final.budget.settled, 6);
  assert.equal(final.implementations.length, 1);
  const [candidate] = final.attempts;
  assert.ok(candidate?.review && final.acceptance);
  assert.equal(candidate.candidate.binding.runId, final.runId);
  assert.equal(candidate.candidate.binding.planInvocationId, saved.plan.receipt.invocationId);
  assert.equal(candidate.candidate.binding.planDigest, saved.plan.accepted.digest);
  assert.equal(final.acceptance.candidateDigest, candidate.candidate.digest);
  assert.equal(final.acceptance.planDigest, saved.plan.accepted.digest);
  assert.ok(candidate.checks.every((check) => check.passed));
  assert.deepEqual(
    final.budget.reservations.map((item) => item.role),
    ["planner", "planner", "implementer", "implementer", "reviewer", "reviewer"],
  );
  assert.equal((await run.launch(start).done).stdout, delivered.stdout);
  assert.equal((await run.resume(final.runId).done).stdout, delivered.stdout);
  assert.equal(readFileSync(saved.reportPath, "utf8").trim(), initial.stdout.trim());
  assert.equal(run.provider.arrivals.length, 6);
});
