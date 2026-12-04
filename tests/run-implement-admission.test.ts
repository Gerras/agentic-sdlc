import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { writeFixture } from "./fixtures/intake-cli.js";
import { taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";
import { resumeRun, runRows } from "./fixtures/run-cli.js";
import {
  assertCheckpoint,
  baseSource,
  checkpointRows,
  exportPath,
  queueImplement,
  runCli,
  sha256,
} from "./fixtures/run-implement.js";

const crlfSource = baseSource.replaceAll("\n", "\r\n");

test("an edit grant for a newer source commit holds the queued Implement", async (t) => {
  const queued = await queueImplement(t, "implement-revision-grant");
  const { fixture, git, commit, started, planReceipt, revision } = queued;
  const { runId } = started;
  writeFixture(fixture.project, { [exportPath]: "// The grant is for this newer source.\n" });
  git("add", "--", exportPath);
  const newer = commit();
  assert.notEqual(newer, revision);

  const observed = runCli(fixture, runId, ["observe", "--task", "1.1", "--candidate", newer]);
  assert.equal(observed.status, 0, observed.stderr);
  const policyOutput: unknown = JSON.parse(observed.stdout);
  assert.partialDeepStrictEqual(policyOutput, {
    policy: {
      eligibleTaskIds: ["1.1"],
      tasks: [
        { id: "1.1", prospectiveGrant: { action: "edit", scope: [exportPath], revision: newer } },
      ],
    },
  });
  const pending = checkpointRows(fixture);
  const unclaimed = runRows(fixture);
  const blocked = await resumeRun(fixture, runId);
  assert.equal(blocked.transition, "blocked");
  assert.partialDeepStrictEqual(blocked.output, { deliveryPlan: planReceipt });
  assert.deepEqual(checkpointRows(fixture), pending);
  assert.deepEqual(runRows(fixture), unclaimed);

  const restored = runCli(fixture, runId, [
    "observe",
    "--task",
    "1.1",
    "--candidate",
    revision,
    "--scope",
    exportPath,
  ]);
  assert.equal(restored.status, 0, restored.stderr);
  const implemented = await resumeRun(fixture, runId);
  assert.equal(implemented.transition, "committed");
  assertCheckpoint(queued, implemented.output);
  assert.equal(git("rev-parse", "HEAD"), newer);
});

test("a clean CRLF checkout qualifies against its sealed LF Git blob", async (t) => {
  const queued = await queueImplement(t, "implement-clean-crlf", {
    normalizeCrLf: true,
  });
  const { fixture, git, started, capturedBase } = queued;
  assert.equal(git("status", "--porcelain", "--", exportPath), "");
  assert.partialDeepStrictEqual(capturedBase, {
    trackedChanges: [
      {
        path: exportPath,
        mode: "100644",
        digest: sha256(crlfSource),
        gitDigest: sha256(baseSource),
      },
    ],
  });

  const implemented = await resumeRun(fixture, started.runId);
  assert.equal(implemented.transition, "committed");
  assertCheckpoint(queued, implemented.output);
  assert.equal(readFileSync(join(fixture.project, exportPath), "utf8"), crlfSource);
});

for (const change of ["content", "mode"] as const) {
  test(`a captured CRLF checkout with changed ${change} keeps Implement pending`, async (t) => {
    const changed = crlfSource.replace('return "";', 'return "edited";');
    const queued = await queueImplement(t, `implement-dirty-${change}`, {
      normalizeCrLf: true,
      checkoutSource: change === "content" ? changed : crlfSource,
      checkoutExecutable: change === "mode",
    });
    const { fixture, started, capturedBase } = queued;
    const mode = change === "mode" ? "100755" : "100644";
    const normalized = change === "mode" ? baseSource : changed.replaceAll("\r\n", "\n");
    assert.partialDeepStrictEqual(capturedBase, {
      trackedChanges: [{ path: exportPath, mode, gitDigest: sha256(normalized) }],
    });
    const pending = checkpointRows(fixture);
    const held = await resumeRun(fixture, started.runId);
    assert.equal(held.transition, "finished");
    assert.deepEqual(checkpointRows(fixture), pending);
  });
}

test("unrelated ready work and its policy decision leave one qualified Implement task", async (t) => {
  const tasks = tasksDocument(
    {
      "1.1": taskOne,
      "1.2": { ...taskTwo, dependsOn: [], writeScope: ["tests/export.test.ts"] },
    },
    false,
  );
  const queued = await queueImplement(t, "implement-disjoint-task", { tasks });
  const { fixture, started } = queued;
  assert.partialDeepStrictEqual(started.output, { initialTaskIds: ["1.1", "1.2"] });
  const escalated = runCli(fixture, started.runId, [
    "decide",
    "--task",
    "1.2",
    "--kind",
    "escalate",
    "--reason",
    "Review the test scope first",
  ]);
  assert.equal(escalated.status, 0, escalated.stderr);
  const implemented = await resumeRun(fixture, started.runId);
  assert.equal(implemented.transition, "committed");
  assert.partialDeepStrictEqual(implemented.output, { policy: { eligibleTaskIds: ["1.1"] } });
  assertCheckpoint(queued, implemented.output);
});

test("two ready tasks matching the fixture leave the original Implement pending", async (t) => {
  const tasks = tasksDocument({ "1.1": taskOne, "1.2": taskOne }, false);
  const { fixture, started } = await queueImplement(t, "implement-ambiguous-tasks", { tasks });
  assert.partialDeepStrictEqual(started.output, { initialTaskIds: ["1.1", "1.2"] });
  const pending = checkpointRows(fixture);
  const held = await resumeRun(fixture, started.runId);
  assert.equal(held.transition, "finished");
  assert.deepEqual(checkpointRows(fixture), pending);
});

test("a captured write-scope edit in the selected tasks file holds Implement against the older tree", async (t) => {
  const edited = tasksDocument(
    {
      "1.1": { ...taskOne, writeScope: [exportPath, "src/format.ts"] },
      "1.2": taskTwo,
    },
    false,
  );
  const { fixture, started, capturedBase, planReceipt } = await queueImplement(
    t,
    "implement-dirty-task-definition",
    { checkoutTasks: edited },
  );
  assert.deepEqual(capturedBase.trackedChanges, []);
  const pending = checkpointRows(fixture);
  const unclaimed = runRows(fixture);
  const held = await resumeRun(fixture, started.runId);
  assert.equal(held.transition, "finished");
  assert.partialDeepStrictEqual(held.output, { deliveryPlan: planReceipt });
  assert.deepEqual(checkpointRows(fixture), pending);
  assert.deepEqual(runRows(fixture), unclaimed);
});

test("selected task checkout conversion and progress preserve the equivalent Git base", async (t) => {
  const tasks = tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false);
  const progress = tasks.replace("- [ ] 1.2", "- [x] 1.2").replaceAll("\n", "\r\n");
  const queued = await queueImplement(t, "implement-task-progress-crlf", {
    tasks,
    normalizeTaskCrLf: true,
    checkoutTasks: progress,
  });
  const { fixture, started, capturedBase } = queued;
  assert.partialDeepStrictEqual(capturedBase, {
    taskFile: { mode: "100644", normalizeLineEndings: true },
  });
  const implemented = await resumeRun(fixture, started.runId);
  assert.equal(implemented.transition, "committed");
  assertCheckpoint(queued, implemented.output);
});
