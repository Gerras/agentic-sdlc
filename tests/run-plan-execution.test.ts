import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../src/controller/intake/openspec.js";
import { resumeRun, startRun, statusRun } from "./fixtures/run-cli.js";
import {
  assertPlanCheckpoint,
  planCheckpointRows,
  queuePlan,
  type RunFixture,
} from "./fixtures/run-plan.js";

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));

function runOptions(fixture: RunFixture, runId: string) {
  return ["--run", runId, "--state-dir", fixture.stateDir];
}

function planReceipt(output: unknown) {
  assert.ok(isRecord(output) && isRecord(output.deliveryPlan));
  return output.deliveryPlan;
}

test("a fresh CLI resume runs Plan once and queues exactly one Implement", async (t) => {
  const queued = await queuePlan(t, "execute-plan");
  const { fixture, started, entry, pending } = queued;
  for (const read of [
    await statusRun(fixture, started.runId),
    await startRun(fixture, "execute-plan"),
  ]) {
    assert.partialDeepStrictEqual(read.output, { deliveryEntry: entry });
    assert.equal(Object.hasOwn(read.output, "deliveryPlan"), false);
  }
  assert.deepEqual(planCheckpointRows(fixture), pending);

  const resumes = await Promise.all([
    resumeRun(fixture, started.runId),
    resumeRun(fixture, started.runId),
  ]);
  const commits = resumes.filter(({ transition }) => transition === "committed");
  assert.equal(commits.length, 1);
  const [executed] = commits;
  assert.ok(executed);
  const { checkpoint, receipt } = assertPlanCheckpoint(queued);
  const repeated = await resumeRun(fixture, started.runId);
  assert.equal(repeated.transition, "finished");
  for (const response of [executed, repeated, await statusRun(fixture, started.runId)]) {
    assert.equal(response.runId, started.runId);
    assert.equal(response.invocationId, started.invocationId);
    assert.equal(response.reportPath, started.reportPath);
    assert.deepEqual(planReceipt(response.output), receipt);
    assert.partialDeepStrictEqual(response.output, { deliveryEntry: entry });
  }
  assert.deepEqual(planCheckpointRows(fixture), checkpoint);
});

test("a fresh CLI resume recovers the committed Plan after its reply is lost", async (t) => {
  const queued = await queuePlan(t, "interrupted-plan-reply");
  const { fixture, started } = queued;
  const preload = new URL("./fixtures/stage-commit-fault.js", import.meta.url).href;
  unlinkSync(started.reportPath);
  const interrupted = spawnSync(
    process.execPath,
    ["--import", preload, cli, "resume", ...runOptions(fixture, started.runId)],
    { cwd: dirname(fixture.project), encoding: "utf8", timeout: 30_000 },
  );
  assert.ifError(interrupted.error);
  assert.equal(interrupted.status, 73, interrupted.stderr);
  assert.equal(interrupted.stdout, "");
  assert.equal(existsSync(started.reportPath), false);
  const { checkpoint, receipt } = assertPlanCheckpoint(queued);

  const resumed = await resumeRun(fixture, started.runId);
  assert.equal(resumed.transition, "finished");
  assert.equal(resumed.runId, started.runId);
  assert.equal(resumed.invocationId, started.invocationId);
  assert.equal(resumed.reportPath, started.reportPath);
  assert.equal(existsSync(resumed.reportPath), true);
  assert.deepEqual(planReceipt(resumed.output), receipt);
  assert.deepEqual(planCheckpointRows(fixture), checkpoint);
});

test("an escalation after Plan is queued blocks execution and preserves the entry", async (t) => {
  const { fixture, started, entry, pending } = await queuePlan(t, "hold-queued-plan");
  const taskDecision = ["--task", "1.1", "--kind", "escalate"];
  const reason = "Resolve the export contract first";
  const escalated = spawnSync(
    process.execPath,
    [cli, "decide", ...runOptions(fixture, started.runId), ...taskDecision, "--reason", reason],
    { cwd: dirname(fixture.project), encoding: "utf8", timeout: 30_000 },
  );
  assert.ifError(escalated.error);
  assert.equal(escalated.status, 0, escalated.stderr);

  for (let attempt = 0; attempt < 2; attempt++) {
    const held = await resumeRun(fixture, started.runId);
    assert.equal(held.transition, "blocked");
    assert.equal(held.runId, started.runId);
    assert.partialDeepStrictEqual(held.output, { deliveryEntry: entry });
    assert.ok("policy" in held.output && isRecord(held.output.policy));
    assert.deepEqual(held.output.policy.eligibleTaskIds, []);
    assert.equal(Object.hasOwn(held.output, "deliveryPlan"), false);
    assert.deepEqual(planCheckpointRows(fixture), pending);
  }
});
