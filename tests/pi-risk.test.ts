import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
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
