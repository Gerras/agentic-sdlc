import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cliLauncher } from "./fixtures/pi-cli-launch.js";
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
  assert.equal(reportOf(stopped.stdout).risk?.handoff, "Developer declined the critical edit.");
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

test("a committed critical signal survives interruption and rejects duplicate or opposite choices", async (t) => {
  const run = await recoveryProject(t, "high-approve", undefined, {
    preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
    env: { PI_TEST_KILL_AT: "Critical decision" },
  });
  commitRisk(run.target, { tasks: { "1.1": "critical" } });
  const parked = reportOf((await run.startRun().done).stdout);
  assert.ok(parked.pending?.kind === "critical-edit");
  const { runId, pending } = parked;
  const approval = `approve:${pending.token}`;
  const stopped = await run.resume(runId, approval).done;
  assert.match(stopped.stderr, /Decision signal committed/u);
  for (const choice of [approval, `stop:${pending.token}`]) {
    assert.match((await run.resume(runId, choice).done).stderr, /decision refused: duplicate/u);
  }
  assert.equal(run.provider.arrivals.length, 0);
  const resumed = await run.resume(runId).done;
  const report = reportOf(resumed.stdout);
  assert.equal(report.status, "accepted");
  assert.deepEqual(report.decisions, [{ ...pending, action: "approve" }]);
  assert.equal((await run.resume(runId).done).stdout, resumed.stdout);
  assert.equal(run.provider.arrivals.length, 10);
});

test("critical approval cannot cross runs, release changed inputs or revive cancellation", async (t) => {
  const run = await recoveryProject(t, "high-approve");
  commitRisk(run.target, { tasks: { "1.1": "critical" } });
  const a = reportOf((await run.startRun().done).stdout);
  const b = reportOf((await run.startRun().done).stdout);
  assert.ok(a.pending && b.pending);
  assert.notEqual(a.runId, b.runId);
  const approval = `approve:${a.pending.token}`;
  assert.equal((await run.resume(b.runId, approval).done).code, 1);
  assert.deepEqual(reportOf((await run.resume(b.runId).done).stdout).pending, b.pending);
  const terminal = cliLauncher(
    t,
    {
      ...process.env,
      AGENTIC_SDLC_PI_PROFILE: run.target.profile,
      AGENTIC_SDLC_PI_MODEL: "qualification/controlled",
      NODE_OPTIONS: `--import=${new URL("./fixtures/pi-progress-tty.js", import.meta.url).href}`,
      PI_TEST_STDOUT_TTY: "1",
    },
    run.target.state,
  );
  const path = join(run.target.state, b.runId, "report.json");
  const pause = terminal(["--resume", b.runId, "--controls"]);
  pause.input("pause\n");
  const paused = await pause.done;
  assert.match(paused.stdout, /"status": "paused"/u);
  assert.match(paused.stdout, /"nextAction": "Pause confirmed/u);
  assert.equal(reportOf(readFileSync(path, "utf8")).risk?.handoff, undefined);
  const waiting = await terminal(["--resume", b.runId]).done;
  assert.match(waiting.stdout, /"nextAction": ".*approve:.* or stop:/u);
  assert.ok(!waiting.stdout.includes(b.pending.token));
  assert.deepEqual(reportOf(readFileSync(path, "utf8")).pending, b.pending);
  const task = join(run.target.state, a.runId, "candidate/openspec/changes/fix-quantity/tasks.md");
  writeFileSync(task, "changed after admission");
  assert.match((await run.resume(a.runId, approval).done).stderr, /stale critical edit decision/u);
  const result = await terminal(["--cancel", b.runId]).done;
  assert.match(result.stdout, /"status": "cancelled"/u);
  assert.match(result.stdout, /"responsible": "developer"/u);
  assert.match(result.stdout, /"nextAction": ".*unfinished work/u);
  assert.match(result.stdout, /"remainingWork": "Plan, implementation, checks and review"/u);
  assert.doesNotMatch(result.stdout, /arrange architecture review|--decision approve:/u);
  const bytes = readFileSync(path, "utf8");
  const cancelled = reportOf(bytes);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.risk?.level, "critical");
  assert.equal(cancelled.risk?.handoff, undefined);
  assert.equal(cancelled.pending, undefined);
  assert.equal((await terminal(["--resume", b.runId]).done).stdout, result.stdout);
  assert.equal(readFileSync(path, "utf8"), bytes);
  assert.equal((await run.resume(b.runId, `approve:${b.pending.token}`).done).code, 1);
  assert.equal(run.provider.arrivals.length, 0);
});

for (const mode of ["approve", "contract-request"] as const) {
  test(`a critical edit cannot authorize an additional action: ${mode}`, async (t) => {
    const run = await recoveryProject(t, mode);
    commitRisk(run.target, { tasks: { "1.1": "critical" } });
    const parked = reportOf((await run.startRun().done).stdout);
    assert.ok(parked.pending);
    const result = await run.resume(parked.runId, `approve:${parked.pending.token}`).done;
    const report = reportOf(result.stdout);
    assert.equal(report.status, "unverified");
    assert.equal(
      report.escalation?.path,
      mode === "approve" ? "checks/quantity.test.mjs" : "contracts/private.json",
    );
    assert.equal(report.escalation?.level, "critical");
    assert.equal(report.implementations[0]?.status, "failed");
    assert.deepEqual(report.attempts, []);
    assert.equal(report.acceptance, undefined);
    assert.equal((await run.resume(parked.runId).done).stdout, result.stdout);
    assert.equal(run.provider.arrivals.length, 5);
  });
}
