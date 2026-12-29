import assert from "node:assert/strict";
import { test } from "node:test";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("local Plan approval releases exactly the reviewed Plan to Implement", async (t) => {
  const run = await recoveryProject(t, "approve");
  const args = [
    "--project",
    run.target.project,
    "--revision",
    run.target.base,
    "--change",
    change,
    "--request-key",
    "plan-approval",
  ];
  const start = [...args, "--await-plan-approval"];
  const waiting = await run.launch(start).done;
  const parked = reportOf(waiting.stdout);
  const { runId, pending, plan } = parked;
  assert.equal(parked.status, "waiting");
  assert.ok(pending?.kind === "approve-plan" && plan);
  assert.equal(pending.planDigest, plan.accepted.digest);
  assert.equal(pending.invocationId, plan.receipt.invocationId);
  assert.equal(pending.requirementsDigest, parked.requirementsDigest);
  assert.equal(pending.base, run.target.base);
  assert.deepEqual(pending.scope, ["src/quantity.mjs"]);
  assert.deepEqual(pending.choices, ["approve", "stop"]);
  assert.deepEqual(parked.implementations, []);
  assert.equal((await run.resume(runId).done).stdout, waiting.stdout);
  assert.match((await run.launch(args).done).stderr, /Conflicting start request key/u);
  assert.match((await run.resume(runId, "approve:other").done).stderr, /stale Plan decision/u);
  assert.equal(run.provider.arrivals.length, 2);
  const approved = await run.resume(runId, `approve:${pending.token}`).done;
  assert.equal(approved.code, 0, approved.stderr);
  const report = reportOf(approved.stdout);
  assert.deepEqual(report.plan, plan);
  assert.deepEqual(report.decisions, [{ ...pending, action: "approve" }]);
  assert.equal(report.implementations.length, 1);
  assert.equal((await run.resume(runId).done).stdout, approved.stdout);
  assert.equal(run.provider.arrivals.length, 6);
});

test("declining the Plan stops without a writer even at the submission ceiling", async (t) => {
  const run = await recoveryProject(t, "approve");
  const start = [
    "--project",
    run.target.project,
    "--revision",
    run.target.base,
    "--change",
    change,
    "--max-submissions",
    "2",
    "--await-plan-approval",
  ];
  const parked = reportOf((await run.launch(start).done).stdout);
  assert.ok(parked.pending?.kind === "approve-plan");
  assert.deepEqual(parked.pending.choices, ["stop"]);
  const refused = await run.resume(parked.runId, `approve:${parked.pending.token}`).done;
  assert.match(refused.stderr, /stale Plan decision/u);
  const stopped = await run.resume(parked.runId, `stop:${parked.pending.token}`).done;
  const report = reportOf(stopped.stdout);
  assert.equal(report.status, "unverified");
  assert.equal(report.reason, "Developer declined the Plan.");
  assert.equal(report.pending, undefined);
  assert.deepEqual(report.implementations, []);
  assert.equal((await run.resume(parked.runId).done).stdout, stopped.stdout);
  assert.equal(run.provider.arrivals.length, 2);
});
