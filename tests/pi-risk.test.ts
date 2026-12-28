import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

/** Pins a policy in the disposable Git fixture, then leaves a different policy in the working tree. */
function commitRisk(target: { project: string; base: string }, riskPolicy: unknown) {
  const file = join(target.project, "openspec/harness.json");
  const original = readFileSync(file, "utf8");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(original), riskPolicy }));
  const cwd = target.project;
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qam",
      "risk profile",
    ],
    { cwd },
  );
  target.base = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
  writeFileSync(file, original);
}

for (const level of ["high", "critical"] as const) {
  test(`a committed ${level} path stops before Plan even when the working tree removes the rule`, async (t) => {
    const run = await recoveryProject(t, "approve");
    commitRisk(run.target, { paths: { "src/quantity.mjs": level }, tasks: { "1.1": "low" } });
    const result = await run.startRun().done;
    assert.equal(result.code, 1);
    const report = reportOf(result.stdout);
    assert.equal(report.status, "unverified");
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
    assert.match(report.reason ?? "", /architecture.*independent feature acceptance/u);
    assert.equal(report.reason?.includes("explicit developer approval"), level === "critical");
    assert.equal(report.plan, undefined);
    assert.equal(report.acceptance, undefined);
    assert.deepEqual(report.attempts, []);
    assert.deepEqual(report.budget.reservations, []);
    assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
    assert.equal(run.provider.arrivals.length, 0);
  });
}

test("task and default policy cannot lower each other and medium retains independent Review", async (t) => {
  const run = await recoveryProject(t, "approve");
  commitRisk(run.target, { defaultRisk: "medium", tasks: { "1.1": "low" } });
  const report = reportOf((await run.startRun().done).stdout);
  assert.equal(report.risk?.level, "medium");
  assert.equal(report.status, "accepted");
  assert.equal(report.attempts[0]?.review?.result?.decision, "approved");
  assert.equal(run.provider.arrivals.length, 6);
});

test("invalid committed policy fails before dispatch", async (t) => {
  const run = await recoveryProject(t, "approve");
  commitRisk(run.target, { tasks: { "1.1": "urgent" } });
  const result = await run.startRun().done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /riskPolicy.tasks.1.1/u);
  assert.equal(run.provider.arrivals.length, 0);
});

for (const mode of ["contract-request", "contract-repair"] as const) {
  test(`a contract request fences the current writer and later edits in the same batch: ${mode}`, async (t) => {
    const run = await recoveryProject(t, mode, undefined, {
      preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
      env: { PI_TEST_STDOUT_TTY: "1" },
    });
    const repair = mode === "contract-repair";
    const first = await run.startRun(repair).done;
    const summary = JSON.parse(first.stdout);
    const file = join(run.target.state, summary.report);
    const before = reportOf(readFileSync(file, "utf8"));
    const token = before.pending?.token;
    const stopped = repair ? await run.resume(before.runId, token).done : first;
    const report = reportOf(readFileSync(file, "utf8"));
    const writer = (repair ? report.executions : report.implementations).at(-1);
    assert.equal(report.status, "unverified");
    assert.ok(writer && report.escalation);
    assert.equal(report.escalation.action, "contract_change");
    assert.equal(report.escalation.path, "contracts/private.json");
    assert.equal(report.escalation.originalLevel, "low");
    assert.equal(report.escalation.invocationId, writer.invocationId);
    assert.equal(report.escalation.requirementsDigest, report.requirementsDigest);
    assert.equal(report.risk?.level, "high");
    assert.equal(writer.status, "failed");
    assert.equal(report.repairs, repair ? 1 : 0);
    assert.equal(report.attempts.length, repair ? 1 : 0);
    assert.deepEqual(report.attempts, repair ? before.attempts : []);
    assert.equal(report.acceptance, undefined);
    assert.equal(report.pending, undefined);
    assert.ok(!existsSync(join(writer.root, "contracts/private.json")));
    const source = readFileSync(join(writer.root, "src/quantity.mjs"));
    const original = repair
      ? readFileSync(join(before.attempts[0]?.root ?? "", "src/quantity.mjs"))
      : run.target.sourceBytes;
    assert.deepEqual(source, original);
    assert.match(stopped.stderr, /Write blocked.*Expanded scope/u);
    assert.doesNotMatch(stopped.stdout + stopped.stderr, /private\.json|contract_change/u);
    assert.equal((await run.resume(report.runId, token ?? "stale").done).code, 1);
    assert.equal((await run.resume(report.runId).done).stdout, stopped.stdout);
    assert.equal(run.provider.arrivals.length, repair ? 7 : 3);
  });
}
