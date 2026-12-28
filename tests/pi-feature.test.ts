import assert from "node:assert/strict";
import { test } from "node:test";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitRisk } from "./fixtures/pi-risk.js";

const faults = {
  omitted: /Incomplete feature scenarios/u,
  duplicate: /Invalid feature observation/u,
  "stale-review": /Incompatible Feature binding: reviewDigest/u,
  "unrelated-read": /Missing independent feature-assessor read/u,
} as const;

for (const featureFault of ["omitted", "duplicate", "stale-review", "unrelated-read"] as const) {
  test(`independent feature assessment rejects ${featureFault} on repaired B`, async (t) => {
    const run = await recoveryProject(t, "high-repair", undefined, { featureFault });
    commitRisk(run.target, { tasks: { "1.1": "high" } });
    const result = await run.startRun().done;
    assert.equal(result.code, 1);
    const report = reportOf(result.stdout);
    const b = report.attempts[1];
    assert.ok(b?.feature);
    assert.equal(b.review?.result?.decision, "approved");
    assert.equal(b.checks.length, 2);
    assert.ok(b.checks.every((check) => check.passed));
    assert.equal(b.feature.binding.candidateDigest, b.candidate.digest);
    assert.match(b.feature.error ?? "", faults[featureFault]);
    assert.equal(b.feature.scenarios, undefined);
    assert.equal(report.status, "unverified");
    assert.equal(report.acceptance, undefined);
    assert.equal(report.repairs, 1);
    assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
    assert.equal(run.provider.arrivals.length, 14);
  });
}

test("a held feature submission cannot replay with capacity left", async (t) => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const run = await recoveryProject(
    t,
    "high-approve",
    async (body) => {
      if (body.includes("Assess the integrated feature")) {
        reached.resolve();
        await release.promise;
      }
    },
    { closeOnInput: true, maximumSubmissions: 12 },
  );
  t.after(() => release.resolve());
  commitRisk(run.target, { tasks: { "1.1": "high" } });
  const start = run.startRun();
  const { runId } = await event(start.admitted);
  await event(reached.promise);
  start.close();
  assert.match((await event(start.done)).stderr, /Durable graceful close completed/u);
  release.resolve();
  const first = await run.resume(runId).done;
  const report = reportOf(first.stdout);
  assert.equal(report.status, "budget_blocked");
  assert.match(report.fault ?? "", /"inferenceDenial":"unresolved"/u);
  assert.match(report.budgetBlocker ?? "", /this invocation is unresolved/u);
  assert.equal(report.budget.held, 1);
  assert.equal(report.budget.remaining, 3);
  assert.equal(report.budget.reservations.at(-1)?.role, "feature-assessor");
  assert.equal(report.budget.reservations.at(-1)?.sendId, run.provider.sendIds.at(-1));
  assert.equal(report.attempts[0]?.feature, undefined);
  assert.equal(report.acceptance, undefined);
  assert.equal((await run.resume(runId).done).stdout, first.stdout);
  assert.equal(run.provider.arrivals.length, 9);
});
