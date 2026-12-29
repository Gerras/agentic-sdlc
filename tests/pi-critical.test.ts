import assert from "node:assert/strict";
import { test } from "node:test";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitRisk } from "./fixtures/pi-risk.js";

test("critical risk stops before dispatch even when the working tree removes the rule", async (t) => {
  const level = "critical";
  const run = await recoveryProject(t, "approve");
  commitRisk(run.target, { paths: { "src/quantity.mjs": level }, tasks: { "1.1": "low" } });
  const result = await run.startRun().done;
  assert.equal(result.code, 1);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "waiting");
  assert.ok(report.risk);
  assert.equal(report.risk.level, level);
  assert.deepEqual(report.risk.stages, [
    "architecture",
    "plan",
    "implement",
    "verify",
    "review",
    "accept",
  ]);
  assert.ok(report.pending?.kind === "critical-edit");
  const { token, edit } = report.pending;
  assert.equal(edit.action, "edit");
  assert.deepEqual(edit.scope, ["src/quantity.mjs"]);
  assert.equal(report.pending.base, run.target.base);
  assert.equal(report.pending.requirementsDigest, report.requirementsDigest);
  assert.equal(report.architecture, undefined);
  assert.equal(report.plan, undefined);
  assert.equal(report.acceptance, undefined);
  assert.deepEqual(report.attempts, []);
  assert.deepEqual(report.budget.reservations, []);
  assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
  assert.equal((await run.resume(report.runId, token).done).code, 1);
  assert.equal(run.provider.arrivals.length, 0);
  const stopped = await run.resume(report.runId, `stop:${token}`).done;
  assert.equal(reportOf(stopped.stdout).decisions[0]?.action, "stop");
  assert.equal((await run.resume(report.runId).done).stdout, stopped.stdout);
  assert.equal(run.provider.arrivals.length, 0);
});

test("critical approval releases only the native design review", async (t) => {
  const run = await recoveryProject(t, "high-approve");
  commitRisk(run.target, { tasks: { "1.1": "critical" } });
  const parked = reportOf((await run.startRun().done).stdout);
  assert.ok(parked.pending?.kind === "critical-edit");
  const approved = await run.resume(parked.runId, `approve:${parked.pending.token}`).done;
  const report = reportOf(approved.stdout);
  assert.equal(report.decisions[0]?.action, "approve");
  assert.equal(report.architecture?.result?.decision, "approved");
  assert.equal(report.status, "unverified");
  assert.equal(report.plan, undefined);
  assert.equal((await run.resume(parked.runId).done).stdout, approved.stdout);
  assert.equal(run.provider.arrivals.length, 2);
});
