import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { change } from "./fixtures/pi-project.js";
import { event, recoveryProject } from "./fixtures/pi-recovery.js";
import { addTask } from "./fixtures/pi-selection.js";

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

test("the picker ignores pasted or repeated confirmations and leaves dismissal unadmitted", async (t) => {
  const run = await recoveryProject(t, "approve", undefined, pickerTTY);
  addTask(run.target, ["1.1"], false);
  const args = ["--project", run.target.project, "--change", change, "--pick-task"];
  const picking = run.launch(args);
  await event(picking.picker);
  picking.input("\x1b[200~\r\x1b[201~\x1b[13;1:2u\x1b[13;1:3u\x1b[B\r\x1b");
  const result = await picking.done;
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /blocked after 1.1/u);
  assert.ok(result.stdout.includes("\x1b[?2004l"));
  assert.equal(existsSync(run.target.state), false);
  assert.equal(run.provider.arrivals.length, 0);
});

test("the picker refuses a moved HEAD before reserving a run", async (t) => {
  const run = await recoveryProject(t, "approve", undefined, pickerTTY);
  const picking = run.launch(["--project", run.target.project, "--change", change, "--pick-task"]);
  await event(picking.picker);
  addTask(run.target, [], false);
  picking.input("\r");
  const result = await picking.done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Selected revision changed/u);
  assert.equal(existsSync(run.target.state), false);
  assert.equal(run.provider.arrivals.length, 0);
});

test("the picker explains why no task is eligible without opening a run", async (t) => {
  const run = await recoveryProject(t, "approve", undefined, pickerTTY);
  addTask(run.target, ["1.1"], true);
  const result = await run.launch([
    "--project",
    run.target.project,
    "--change",
    change,
    "--pick-task",
  ]).done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /No initially eligible tasks.*--list-tasks/u);
  assert.equal(existsSync(run.target.state), false);
  assert.equal(run.provider.arrivals.length, 0);
});

test("redirected input cannot start a picker", async (t) => {
  const run = await recoveryProject(t, "approve");
  const result = await run.launch([
    "--project",
    run.target.project,
    "--change",
    change,
    "--pick-task",
  ]).done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /requires a terminal/u);
  assert.equal(existsSync(run.target.state), false);
  assert.equal(run.provider.arrivals.length, 0);
});
