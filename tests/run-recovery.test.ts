import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createFixtureRoleAdapter, FixtureBehavior } from "../src/adapters/fixture-role-adapter.js";
import { resumeRun } from "../src/controller/runs/resume-run.js";
import { stockSchema, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";
import {
  createRunFixture,
  deliveryEntryRows,
  resumeRun as resumeCli,
  runRows,
  startRun,
} from "./fixtures/run-cli.js";

test("a live writer keeps its lease and a fresh CLI takes over after simulated PID reuse", {
  timeout: 90_000,
}, async (context) => {
  const fixture = createRunFixture(context);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const started = await startRun(fixture, "recover-owner", ["--requirement", "Track a run."]);
  const child = fork(
    new URL("./fixtures/hold-run.js", import.meta.url),
    [started.runId, fixture.stateDir],
    {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  const exited = once(child, "exit");
  try {
    const [ready] = await Promise.race([once(child, "message"), exited]);
    assert.equal(ready, "owns-dispatch");
    const competing = await resumeCli(fixture, started.runId);
    assert.equal(competing.transition, "busy");
    assert.equal(competing.dispatchStatus, "pending");
  } finally {
    child.kill("SIGKILL");
    await exited;
  }

  // An unrelated live process now has the PID recorded for the dead lease.
  using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"));
  database
    .prepare("UPDATE runs SET owner_pid = ? WHERE run_id = ?")
    .run(process.pid, started.runId);
  assert.ok(process.kill(process.pid, 0));

  const recovered = await resumeCli(fixture, started.runId);
  assert.equal(recovered.transition, "committed");
  assert.equal(recovered.reportPath, started.reportPath);
  assert.partialDeepStrictEqual(started.output, { status: "planning_required" });
  assert.equal(Object.hasOwn(recovered.output, "deliveryEntry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), []);
  assert.partialDeepStrictEqual(runRows(fixture), [
    {
      run_id: started.runId,
      invocation_id: started.invocationId,
      generation: 2,
      owner_id: null,
      status: "succeeded",
    },
  ]);
});

test("an interrupted, invalid or failed intake cannot enqueue Plan for an otherwise ready run", async (context) => {
  const fixture = createRunFixture(context);
  seedExisting(fixture.specRoot, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false));
  const started = await startRun(fixture, "adapter-outcomes");
  assert.partialDeepStrictEqual(started.output, { status: "ready", initialTaskIds: ["1.1"] });
  const interrupted = await resumeRun(
    started.runId,
    fixture.stateDir,
    createFixtureRoleAdapter(FixtureBehavior.Interrupted),
  );
  assert.equal(interrupted.dispatchStatus, "pending");
  assert.equal(interrupted.transition, "interrupted");
  assert.equal(Object.hasOwn(interrupted, "deliveryEntry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), []);
  const invalid = await resumeRun(
    started.runId,
    fixture.stateDir,
    createFixtureRoleAdapter(FixtureBehavior.InvalidOutput),
  );
  assert.equal(invalid.transition, "committed");
  assert.equal(invalid.dispatchStatus, "invalid_output");
  assert.equal(Object.hasOwn(invalid, "deliveryEntry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), []);
  const replay = await resumeCli(fixture, started.runId);
  assert.equal(replay.transition, "finished");
  assert.equal(replay.dispatchStatus, "invalid_output");
  assert.equal(Object.hasOwn(replay.output, "deliveryEntry"), false);

  const failing = await startRun(fixture, "adapter-failure");
  const failed = await resumeRun(failing.runId, fixture.stateDir, {
    invoke() {
      throw new Error("Fixture failure");
    },
  });
  assert.equal(failed.transition, "committed");
  assert.equal(failed.dispatchStatus, "failed");
  assert.equal(Object.hasOwn(failed, "deliveryEntry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), []);
});

test("a legacy writer remains fenced until its PID exits", async (context) => {
  const fixture = createRunFixture(context);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const started = await startRun(fixture, "legacy-owner", ["--requirement", "Track a run."]);
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const exited = once(child, "exit");
  try {
    assert.ok(child.pid);
    using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"));
    database
      .prepare("UPDATE runs SET generation = 1, owner_id = ?, owner_pid = ? WHERE run_id = ?")
      .run("old-controller", child.pid, started.runId);
    const competing = await resumeCli(fixture, started.runId);
    assert.equal(competing.transition, "busy");
    assert.equal(competing.dispatchStatus, "pending");
  } finally {
    child.kill("SIGKILL");
    await exited;
  }

  const recovered = await resumeCli(fixture, started.runId);
  assert.equal(recovered.transition, "committed");
  assert.equal(recovered.invocationId, started.invocationId);
  assert.partialDeepStrictEqual(runRows(fixture), [
    { run_id: started.runId, generation: 2, owner_id: null, status: "succeeded" },
  ]);
});
