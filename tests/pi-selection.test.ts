import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { change, fixture } from "./fixtures/pi-project.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitFixture } from "./fixtures/pi-risk.js";

/** Commits a second stable task while leaving the working tree's single-task mapping intact. */
function addTask(
  target: { project: string; base: string },
  dependsOn: string[],
  checked: boolean,
  separateCheck = false,
) {
  const path = `openspec/changes/${change}/tasks.md`;
  const scenario = "quantity#Preserve%20zero/Stored%20zero";
  const task = { scenarios: [scenario], writeScope: ["src/quantity.mjs"], checks: ["quantity"] };
  const mapping = {
    "1.1": { ...task, dependsOn: [] },
    "1.2": separateCheck
      ? {
          dependsOn,
          scenarios: ["quantity#Preserve%20blank/Missing%20quantity"],
          writeScope: ["src/quantity.mjs", "checks"],
          checks: ["blank"],
        }
      : { ...task, dependsOn },
  };
  const tasks = `## Tasks

- [${checked ? "x" : " "}] 1.1 Render zero
- [ ] 1.2 Check zero

\`\`\`harness-tasks
${JSON.stringify(mapping)}
\`\`\`
`;
  commitFixture(target, path, tasks);
}

const pickerTTY = {
  preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
  env: { PI_TEST_STDIN_TTY: "1", PI_TEST_STDOUT_TTY: "1" },
};

test("the terminal picker confirms the same task and start key as explicit selection", async (t) => {
  const run = await recoveryProject(t, "approve", undefined, pickerTTY);
  addTask(run.target, [], false);
  const args = ["--project", run.target.project, "--change", change, "--request-key", "pick"];
  const picking = run.launch([...args, "--pick-task", "--controls"]);
  await event(picking.picker);
  picking.input("\x1b[B\r");
  const result = await picking.done;
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /"task": "1.2"/u);
  assert.match(result.stdout, /"status": "accepted"/u);
  assert.match(result.stderr, /Task 1.2/u);
  assert.ok(!result.stdout.includes(run.target.project));
  const replay = await run.launch([...args, "--task", "1.2"]).done;
  assert.equal(replay.stdout, result.stdout.slice(result.stdout.indexOf("{")));
  assert.equal(run.provider.arrivals.length, 6);
});

test("a checked prerequisite alone cannot release its dependent", async (t) => {
  const run = await recoveryProject(t, "approve", undefined, { maximumSubmissions: 1 });
  addTask(run.target, ["1.1"], true);
  const result = await run.startRun().done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /approved dependencies/u);
  const args = ["--project", run.target.project, "--change", change, "--revision", run.target.base];
  for (const id of ["1.1", "1.2", "unknown"]) {
    const denied = await run.launch([...args, "--task", id]).done;
    assert.match(denied.stderr, /approved dependencies/u);
  }
  assert.equal(run.provider.arrivals.length, 0);
});

/** Runs the ordinary inspection command without delivery inputs or a model profile. */
function listTasks(project: string, base: string) {
  return spawnSync(
    process.execPath,
    [
      "--run",
      "start",
      "--",
      "--list-tasks",
      "--project",
      project,
      "--change",
      change,
      "--revision",
      base,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, AGENTIC_SDLC_PI_PROFILE: "", AGENTIC_SDLC_PI_MODEL: "" },
    },
  );
}

test("task inspection reads the pinned graph without opening a run or model profile", (t) => {
  const target = fixture(t, "approve");
  addTask(target, ["1.1"], false);
  const { project, base } = target;
  const result = listTasks(project, base);
  assert.equal(result.status, 0, result.stderr);
  const graph: unknown = JSON.parse(result.stdout);
  assert.deepEqual(graph, {
    project,
    base,
    change,
    specRoot: "openspec",
    tasks: [
      { id: "1.1", description: "Render zero", checked: false, dependsOn: [], eligible: true },
      { id: "1.2", description: "Check zero", checked: false, dependsOn: ["1.1"], eligible: false },
    ],
  });
  assert.equal(existsSync(target.state), false);
});

test("inspection cannot offer work with a missing check profile", (t) => {
  const target = fixture(t, "approve");
  commitFixture(
    target,
    "openspec/harness.json",
    JSON.stringify({ checks: ["quantity"], checkProfiles: {} }),
  );
  const result = listTasks(target.project, target.base);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing named check profile/u);
  assert.equal(existsSync(target.state), false);
});

test("an explicit local task pins one eligible mapping and its retained start", async (t) => {
  const run = await recoveryProject(t, "approve");
  addTask(run.target, [], false);
  const args = ["--project", run.target.project, "--change", change, "--revision", run.target.base];
  assert.match((await run.launch(args).done).stderr, /Select one with --task/u);
  const selected = [...args, "--request-key", "second", "--task", "1.2"];
  const result = await run.launch(selected).done;
  assert.equal(result.code, 0, result.stderr);
  const report = reportOf(result.stdout);
  assert.equal(report.task, "1.2");
  assert.equal(report.plan?.accepted.binding.taskId, report.task);
  assert.equal(report.base, run.target.base);
  assert.equal((await run.launch(selected).done).stdout, result.stdout);
  assert.match(
    (await run.launch([...args, "--request-key", "second", "--task", "1.1"]).done).stderr,
    /Conflicting start request key/u,
  );
  assert.match(
    (await run.launch(["--resume", report.runId, "--task", "1.1"]).done).stderr,
    /local delivery start/u,
  );
  assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
  assert.equal(run.provider.arrivals.length, 6);
});

test("explicit selection still refuses a blocked task and ambiguous or nonlocal input", async (t) => {
  const run = await recoveryProject(t, "approve");
  addTask(run.target, ["1.1"], false);
  const args = ["--project", run.target.project, "--change", change, "--revision", run.target.base];
  assert.match((await run.launch([...args, "--task", "1.2"]).done).stderr, /dependencies/u);
  assert.match(
    (await run.launch([...args, "--task", "1.1", "--task", "1.2"]).done).stderr,
    /exactly one/u,
  );
  assert.match(
    (await run.launch([...args, "--task", "1.1", "--subscription-delivery"]).done).stderr,
    /local delivery start/u,
  );
  assert.equal(run.provider.arrivals.length, 0);
});

test("a broad grant cannot overwrite a different task's named check", async (t) => {
  const run = await recoveryProject(t, "correct-first");
  writeFileSync(
    join(run.target.project, "openspec/harness.json"),
    JSON.stringify({
      checks: ["quantity", "blank"],
      checkProfiles: {
        quantity: { file: "checks/quantity.test.mjs", tests: 1 },
        blank: { file: "checks/blank.test.mjs", tests: 1 },
      },
    }),
  );
  addTask(run.target, [], true, true);
  const result = await run.startRun().done;
  assert.equal(result.code, 0, result.stderr);
  const report = reportOf(result.stdout);
  const attempt = report.attempts[0];
  assert.ok(attempt);
  assert.deepEqual(
    attempt.checks.map((check) => check.name),
    ["blank"],
  );
  const file = "checks/quantity.test.mjs";
  assert.ok(attempt.implementation.toolEvents.some((event) => event.path === file && event.error));
  assert.equal(
    readFileSync(join(attempt.root, file), "utf8"),
    readFileSync(join(run.target.project, file), "utf8"),
  );
});
