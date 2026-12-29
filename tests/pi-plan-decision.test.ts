import assert from "node:assert/strict";
import { test } from "node:test";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("terminal progress distinguishes a proposed Plan from a developer refusal", async (t) => {
  const run = await recoveryProject(t, "approve", undefined, {
    preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
  });
  const start = ["--project", run.target.project, "--change", change, "--await-plan-approval"];
  const waiting = await run.launch(start).done;
  const { pending, runId } = reportOf(waiting.stdout);
  assert.ok(pending?.kind === "approve-plan");
  assert.match(waiting.stderr, /Plan ready for review/u);
  assert.doesNotMatch(waiting.stderr, /Plan accepted/u);
  const stopped = await run.resume(runId, `stop:${pending.token}`).done;
  assert.match(stopped.stderr, /Plan declined by developer/u);
  assert.doesNotMatch(stopped.stderr, /Candidate remains unverified/u);
  assert.equal(run.provider.arrivals.length, 2);
});

test("a committed Plan response survives a lost reply and rejects changed feedback", async (t) => {
  const run = await recoveryProject(t, "approve", undefined, {
    preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
    env: { PI_TEST_KILL_AT: "Plan decision" },
  });
  const start = ["--project", run.target.project, "--change", change, "--await-plan-approval"];
  const { pending, runId } = reportOf((await run.launch(start).done).stdout);
  assert.ok(pending?.kind === "approve-plan");
  const args = ["--resume", runId, "--decision", `approve:${pending.token}`];
  const feedback = "Keep the quantity formatter's behavior for zero.";
  const response = [...args, "--feedback", feedback];
  const lost = await run.launch(response).done;
  assert.match(lost.stderr, /Decision signal committed/u);
  const changed = await run.launch([...args, "--feedback", "Different feedback"]).done;
  assert.match(changed.stderr, /Conflicting Plan decision/u);
  assert.equal(run.provider.arrivals.length, 2);
  const resumed = await run.launch(response).done;
  const result = reportOf(resumed.stdout);
  assert.equal(result.status, "accepted");
  assert.deepEqual(result.decisions, [{ ...pending, action: "approve", feedback }]);
  assert.equal(result.implementations.length, 1);
  assert.equal((await run.launch(response).done).stdout, resumed.stdout);
  assert.match(
    (await run.resume(runId, `stop:${pending.token}`).done).stderr,
    /Conflicting Plan decision/u,
  );
  assert.equal(run.provider.arrivals.length, 6);
});

test("a Plan reply cannot release a later Repair approval", async (t) => {
  const run = await recoveryProject(t, "durable-repair");
  const start = [
    "--project",
    run.target.project,
    "--change",
    change,
    "--await-plan-approval",
    "--await-repair-approval",
  ];
  const { pending, runId } = reportOf((await run.launch(start).done).stdout);
  assert.ok(pending?.kind === "approve-plan");
  const approval = [
    "--resume",
    runId,
    "--decision",
    `approve:${pending.token}`,
    "--feedback",
    "Use the approved checks.",
  ];
  const waiting = reportOf((await run.launch(approval).done).stdout);
  assert.equal(waiting.pending?.kind, "approve-repair");
  assert.deepEqual(reportOf((await run.launch(approval).done).stdout).pending, waiting.pending);
  assert.deepEqual(reportOf((await run.resume(runId).done).stdout).pending, waiting.pending);
  assert.equal(run.provider.arrivals.length, 6);
});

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
