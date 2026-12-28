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

test("critical approval requires Architecture, Review, checks and feature assessment", async (t) => {
  const run = await recoveryProject(t, "high-approve");
  commitRisk(run.target, { tasks: { "1.1": "critical" } });
  const parked = reportOf((await run.startRun().done).stdout);
  assert.ok(parked.pending?.kind === "critical-edit");
  const approved = await run.resume(parked.runId, `approve:${parked.pending.token}`).done;
  const report = reportOf(approved.stdout);
  assert.equal(report.decisions[0]?.action, "approve");
  assert.equal(report.architecture?.result?.decision, "approved");
  assert.equal(report.status, "accepted");
  const a = report.attempts[0];
  assert.ok(report.plan && a?.feature?.scenarios && report.acceptance);
  assert.equal(a.review?.result?.decision, "approved");
  assert.equal(report.acceptance.candidateDigest, a.feature.binding.candidateDigest);
  assert.equal(report.risk?.handoff, undefined);
  assert.doesNotMatch(a.feature.receipt.prompt, new RegExp(parked.pending.token));
  assert.equal((await run.resume(parked.runId).done).stdout, approved.stdout);
  assert.equal(run.provider.arrivals.length, 10);
});

test("the critical edit decision cannot authorize the separate Repair", async (t) => {
  const run = await recoveryProject(t, "high-repair");
  commitRisk(run.target, { tasks: { "1.1": "critical" } });
  const parked = reportOf((await run.startRun(true).done).stdout);
  assert.ok(parked.pending?.kind === "critical-edit");
  const decision = `approve:${parked.pending.token}`;
  const waiting = reportOf((await run.resume(parked.runId, decision).done).stdout);
  assert.equal(waiting.status, "waiting");
  assert.ok(waiting.pending?.kind === "approve-repair");
  assert.equal(waiting.risk?.handoff, undefined);
  assert.equal(run.provider.arrivals.length, 8);
  assert.equal((await run.resume(parked.runId, decision).done).code, 1);
  assert.equal(run.provider.arrivals.length, 8);
  const final = await run.resume(parked.runId, waiting.pending.token).done;
  const report = reportOf(final.stdout);
  assert.equal(report.status, "accepted");
  assert.equal(report.repairs, 1);
  assert.deepEqual(
    report.decisions.map(({ kind }) => kind),
    ["critical-edit", "approve-repair"],
  );
  assert.equal(
    report.acceptance?.candidateDigest,
    report.attempts[1]?.feature?.binding.candidateDigest,
  );
  assert.equal((await run.resume(parked.runId).done).stdout, final.stdout);
  assert.equal(run.provider.arrivals.length, 14);
});
