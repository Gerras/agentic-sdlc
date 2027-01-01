import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateWorkflow } from "../src/controller/workflow/validate.js";
import { planWorkflow } from "../v2/plan-binding.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("an imported Plan cannot be replaced by a finding or compete with a second source", () => {
  const { graph, stages } = planWorkflow;
  const entry = graph.entries.find(({ id }) => id === "imported");
  assert.ok(entry);
  const replace = (changed: typeof entry) => ({
    ...graph,
    entries: graph.entries.map((item) => (item === entry ? changed : item)),
  });
  assert.throws(
    () =>
      validateWorkflow(replace({ ...entry, inputs: { savedPlan: { type: "finding@1" } } }), stages),
    /entry imported .* input plan requires plan@1/u,
  );
  assert.throws(
    () =>
      validateWorkflow(
        replace({ ...entry, bindings: [...entry.bindings, ...entry.bindings] }),
        stages,
      ),
    /entry imported .* input plan has competing sources/u,
  );
});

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
