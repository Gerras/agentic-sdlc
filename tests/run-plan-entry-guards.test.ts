import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../src/controller/intake/openspec.js";
import { parseReport, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";
import {
  createRunFixture,
  deliveryEntryRows,
  resumeRun,
  runRows,
  startRun,
  statusRun,
} from "./fixtures/run-cli.js";

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const firstTask = "1.1";
const secondTask = "1.2";
const readyTasks = tasksDocument({ [firstTask]: taskOne, [secondTask]: taskTwo }, false);

function decide(fixture: ReturnType<typeof createRunFixture>, runId: string, ...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [cli, "decide", "--run", runId, "--state-dir", fixture.stateDir, "--task", firstTask, ...args],
    { cwd: fixture.project, encoding: "utf8", timeout: 30_000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return parseReport(result.stdout);
}

function firstTaskPolicy(output: object) {
  assert.ok("policy" in output && isRecord(output.policy));
  const policy = output.policy;
  assert.ok(Array.isArray(policy.tasks));
  const task: unknown = policy.tasks.find(
    (item: unknown) => isRecord(item) && item.id === firstTask,
  );
  assert.ok(isRecord(task) && Array.isArray(task.stages));
  return { policy, task, stages: task.stages };
}

for (const risk of ["high", "critical"] as const) {
  test(`fresh CLI intake and resume keep ${risk}-risk Architecture ahead of Plan`, async (t) => {
    const fixture = createRunFixture(t);
    seedExisting(fixture.specRoot, readyTasks);
    writeFixture(fixture.specRoot, {
      "harness.json": JSON.stringify({
        checks: ["unit"],
        riskPolicy: { tasks: { [firstTask]: risk } },
      }),
    });

    const started = await startRun(fixture, `${risk}-architecture-first`);
    assert.partialDeepStrictEqual(started.output, { status: "ready", initialTaskIds: [firstTask] });
    assert.equal(Object.hasOwn(started.output, "deliveryEntry"), false);
    assert.deepEqual(deliveryEntryRows(fixture), []);

    // Recovery must use the captured policy even after the project adopts a low-risk profile.
    writeFixture(fixture.specRoot, { "harness.json": '{"checks":["unit"]}' });
    const committed = await resumeRun(fixture, started.runId);
    assert.equal(committed.transition, "committed");
    assert.equal(committed.dispatchStatus, "succeeded");
    assert.equal(Object.hasOwn(committed.output, "deliveryEntry"), false);
    assert.deepEqual(deliveryEntryRows(fixture), []);
    const { policy, task, stages } = firstTaskPolicy(committed.output);
    assert.equal(policy.policyPinned, true);
    assert.equal(task.risk, risk);
    assert.equal(stages[0], "architecture");
    assert.equal(stages[1], "plan");
    assert.equal(Object.hasOwn(task, "approvalRequest"), risk === "critical");
    assert.equal(Object.hasOwn(task, "prospectiveGrant"), risk === "high");

    const completed = runRows(fixture);
    const repeated = await resumeRun(fixture, started.runId);
    assert.equal(repeated.transition, "finished");
    assert.equal(repeated.invocationId, started.invocationId);
    assert.equal(Object.hasOwn(repeated.output, "deliveryEntry"), false);
    assert.deepEqual(deliveryEntryRows(fixture), []);
    assert.deepEqual(runRows(fixture), completed);
  });
}

test("a Plan-first run waits for its current approval before queuing Plan", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, readyTasks);
  const { runId, invocationId } = await startRun(fixture, "plan-awaits-approval");
  const reason = "Confirm the export contract before planning";
  decide(fixture, runId, "--kind", "escalate", "--reason", reason);

  const committed = await resumeRun(fixture, runId);
  assert.equal(committed.transition, "committed");
  assert.equal(committed.dispatchStatus, "succeeded");
  const held = await resumeRun(fixture, runId);
  assert.equal(held.transition, "finished");
  for (const { output } of [committed, held]) {
    const { policy, task, stages } = firstTaskPolicy(output);
    assert.deepEqual(policy.eligibleTaskIds, []);
    assert.equal(task.risk, "low");
    assert.equal(stages[0], "plan");
    assert.equal(task.escalation, reason);
    assert.equal(Object.hasOwn(output, "deliveryEntry"), false);
  }
  assert.deepEqual(deliveryEntryRows(fixture), []);

  const { task } = firstTaskPolicy(held.output);
  assert.ok(isRecord(task.approvalRequest) && typeof task.approvalRequest.key === "string");
  const approved = decide(
    fixture,
    runId,
    "--kind",
    "approve",
    "--request-key",
    task.approvalRequest.key,
  );
  assert.deepEqual(firstTaskPolicy(approved).policy.eligibleTaskIds, [firstTask]);
  assert.deepEqual(deliveryEntryRows(fixture), []);

  const admitted = await resumeRun(fixture, runId);
  assert.equal(admitted.transition, "finished");
  assert.equal(admitted.invocationId, invocationId);
  assert.partialDeepStrictEqual(admitted.output, { deliveryEntry: { entryId: "plan" } });
  const entries = deliveryEntryRows(fixture);
  assert.equal(entries.length, 1);
  assert.partialDeepStrictEqual({ ...entries[0] }, { cause_invocation_id: invocationId });
  const executed = await resumeRun(fixture, runId);
  assert.equal(executed.transition, "committed");
  assert.partialDeepStrictEqual(executed.output, {
    deliveryEntry: { entryId: "plan" },
    deliveryPlan: { result: { outcome: "planned" } },
  });
  assert.deepEqual(
    deliveryEntryRows(fixture).filter(({ entry_id }) => entry_id === "plan"),
    entries,
  );
});

test("a later escalation preserves the receipt of a legitimately queued Plan", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, readyTasks);
  const { runId } = await startRun(fixture, "plan-before-escalation");
  const queued = await resumeRun(fixture, runId);
  assert.equal(queued.transition, "committed");
  assert.ok("deliveryEntry" in queued.output && isRecord(queued.output.deliveryEntry));
  const receipt = queued.output.deliveryEntry;
  const entries = deliveryEntryRows(fixture);
  assert.equal(entries.length, 1);

  const reason = "Resolve the export contract before implementation";
  const escalated = decide(fixture, runId, "--kind", "escalate", "--reason", reason);
  const status = await statusRun(fixture, runId);
  const repeated = await resumeRun(fixture, runId);
  assert.equal(repeated.transition, "blocked");
  for (const output of [escalated, status.output, repeated.output]) {
    const { policy, task } = firstTaskPolicy(output);
    assert.deepEqual(policy.eligibleTaskIds, []);
    assert.equal(task.escalation, reason);
    assert.ok("deliveryEntry" in output);
    assert.deepEqual(output.deliveryEntry, receipt);
  }
  assert.deepEqual(deliveryEntryRows(fixture), entries);
});

for (const relationship of ["independent", "dependent"] as const) {
  test(`mixed risk holds the shared Plan with ${relationship} tasks`, async (t) => {
    const fixture = createRunFixture(t);
    const independent = relationship === "independent";
    const mapping = {
      [firstTask]: taskOne,
      [secondTask]: independent ? { ...taskTwo, dependsOn: [] } : taskTwo,
    };
    seedExisting(fixture.specRoot, tasksDocument(mapping, false));
    writeFixture(fixture.specRoot, {
      "harness.json": JSON.stringify({
        checks: ["unit"],
        riskPolicy: { tasks: { [secondTask]: "high" } },
      }),
    });
    const initialTaskIds = independent ? [firstTask, secondTask] : [firstTask];
    const started = await startRun(fixture, `${relationship}-high-risk-task`);
    assert.partialDeepStrictEqual(started.output, { status: "ready" });
    assert.ok("initialTaskIds" in started.output);
    assert.deepEqual(started.output.initialTaskIds, initialTaskIds);
    assert.deepEqual(deliveryEntryRows(fixture), []);

    const committed = await resumeRun(fixture, started.runId);
    assert.equal(committed.transition, "committed");
    assert.equal(committed.dispatchStatus, "succeeded");
    assert.equal(Object.hasOwn(committed.output, "deliveryEntry"), false);
    assert.deepEqual(deliveryEntryRows(fixture), []);
    assert.ok("policy" in committed.output && isRecord(committed.output.policy));
    assert.deepEqual(committed.output.policy.eligibleTaskIds, initialTaskIds);
    assert.partialDeepStrictEqual(committed.output.policy.tasks, [
      { id: firstTask, risk: "low" },
      { id: secondTask, risk: "high" },
    ]);

    const completed = runRows(fixture);
    const repeated = await resumeRun(fixture, started.runId);
    assert.equal(repeated.transition, "finished");
    assert.equal(Object.hasOwn(repeated.output, "deliveryEntry"), false);
    assert.deepEqual(deliveryEntryRows(fixture), []);
    assert.deepEqual(runRows(fixture), completed);
  });
}
