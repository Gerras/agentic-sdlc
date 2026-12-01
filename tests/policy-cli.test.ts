import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";
import { createRunFixture, resumeRun, startRun } from "./fixtures/run-cli.js";

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const first = "1.1";
const independent = "1.2";
const contract = "public-types/export.ts";

function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}

function policy(result: unknown) {
  const status = object(object(result).policy);
  assert.ok(Array.isArray(status.tasks));
  const task = status.tasks.map(object).find((task) => task.id === first);
  assert.ok(task);
  return { task, eligible: status.eligibleTaskIds, version: status.version };
}

test("the CLI raises risk on the actual diff and binds approval to the current scope", async (context) => {
  const fixture = createRunFixture(context);
  const mapping = { [first]: taskOne, [independent]: { ...taskTwo, dependsOn: [] } };
  seedExisting(fixture.specRoot, tasksDocument(mapping, false));
  const profile = {
    checks: ["unit"],
    riskPolicy: { defaultRisk: "low", paths: { "public-types": "high" } },
  };
  writeFixture(fixture.specRoot, { "harness.json": JSON.stringify(profile) });

  function git(...args: string[]) {
    return execFileSync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        ...args,
      ],
      { cwd: fixture.project, encoding: "utf8" },
    ).trim();
  }
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  git("add", ".");
  git("commit", "--quiet", "-m", "fixture base");

  const run = await startRun(fixture, "task-risk");
  function invoke(command: string, ...options: string[]) {
    const args = [cli, command, "--run", run.runId, "--state-dir", fixture.stateDir, ...options];
    return spawnSync(process.execPath, args, {
      cwd: fixture.project,
      encoding: "utf8",
      timeout: 30_000,
    });
  }
  function execute(command: string, ...options: string[]) {
    const result = invoke(command, ...options);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return policy(JSON.parse(result.stdout));
  }

  const initial = policy(run.output);
  assert.equal(initial.task.risk, "low");
  assert.deepEqual(initial.task.stages, ["plan", "implement", "verify", "accept"]);
  assert.deepEqual(initial.task.pendingChecks, ["unit"]);
  assert.deepEqual(initial.eligible, [first, independent]);
  assert.ok(initial.task.prospectiveGrant);
  const informed = execute(
    "decide",
    "--task",
    first,
    "--kind",
    "informational",
    "--reason",
    "Review the export",
  );
  assert.deepEqual(informed.eligible, initial.eligible);
  assert.deepEqual(informed.task.informational, ["Review the export"]);

  // Only the sealed policy classifies this path as high risk.
  writeFixture(fixture.specRoot, { "harness.json": '{"checks":["unit"]}' });
  writeFixture(fixture.project, { [contract]: "export type Row = { quantity: number };\n" });
  git("add", "--", contract);
  git("commit", "--quiet", "-m", "candidate changes the export contract");
  const candidate = git("rev-parse", "HEAD");
  const observed = execute("observe", "--task", first, "--candidate", candidate);
  assert.equal(observed.task.risk, "high");
  assert.equal(observed.task.revision, candidate);
  assert.deepEqual(observed.eligible, [independent]);
  assert.ok(Array.isArray(observed.task.stages) && observed.task.stages.includes("architecture"));
  assert.ok(Array.isArray(observed.task.scope) && observed.task.scope.includes(contract));
  const key = object(observed.task.approvalRequest).key;
  assert.ok(typeof key === "string");
  function assertReportedDecision(decision: unknown) {
    const expected = JSON.stringify(decision, null, 2).replace(/^/gmu, "      ");
    assert.ok(readFileSync(run.reportPath, "utf8").includes(expected));
  }
  assertReportedDecision(observed.task.approvalRequest);
  const approval = ["--task", first, "--kind", "approve", "--request-key", key];
  const approved = execute("decide", ...approval);
  assert.deepEqual(approved.eligible, initial.eligible);
  assert.equal(object(approved.task.prospectiveGrant).revision, candidate);
  assertReportedDecision(approved.task.approval);

  const expanded = execute("observe", "--task", first, "--scope", "db/migration.sql");
  assert.deepEqual(expanded.eligible, [independent]);
  assert.notEqual(object(expanded.task.approvalRequest).key, key);
  const stale = invoke("decide", ...approval);
  assert.ifError(stale.error);
  assert.equal(stale.status, 1, stale.stderr);
  assert.deepEqual(execute("status"), expanded);
  assert.deepEqual(policy((await resumeRun(fixture, run.runId)).output), expanded);
  const report = readFileSync(run.reportPath, "utf8");
  assert.match(report, /Awaiting approval/);
  writeFileSync(run.reportPath, "Operator-owned report\n");
  const decision = invoke(
    "decide",
    "--task",
    independent,
    "--kind",
    "informational",
    "--reason",
    "Check output",
  );
  assert.equal(decision.status, 0, decision.stderr);
  const committed = object(JSON.parse(decision.stdout));
  assert.ok(typeof committed.reportPublicationError === "string");
  assert.deepEqual(policy(committed).version, 5);
  assert.equal(readFileSync(run.reportPath, "utf8"), "Operator-owned report\n");
  writeFileSync(run.reportPath, report);
  assert.equal(execute("status").version, 5);
});
