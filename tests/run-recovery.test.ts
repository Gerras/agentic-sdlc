import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { createFixtureRoleAdapter, FixtureBehavior } from "../src/adapters/fixture-role-adapter.js";
import { resumeRun } from "../src/controller/runs/resume-run.js";
import { stockSchema, writeFixture } from "./fixtures/intake-cli.js";
import { createRunFixture, runRows, startRun } from "./fixtures/run-cli.js";

test("a live writer keeps its lease and a fresh process can recover after its death", {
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
    const competing = await resumeRun(started.runId, fixture.stateDir);
    assert.equal(competing.transition, "busy");
    assert.equal(competing.dispatchStatus, "pending");
  } finally {
    child.kill("SIGKILL");
    await exited;
  }

  const recovered = await resumeRun(started.runId, fixture.stateDir);
  assert.equal(recovered.transition, "committed");
  assert.equal(recovered.reportPath, started.reportPath);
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

test("an interrupted fixture remains pending and a malformed reply ends that intent once", async (context) => {
  const fixture = createRunFixture(context);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const started = await startRun(fixture, "adapter-outcomes", ["--requirement", "Observe intake."]);
  const interrupted = await resumeRun(
    started.runId,
    fixture.stateDir,
    createFixtureRoleAdapter(FixtureBehavior.Interrupted),
  );
  assert.equal(interrupted.dispatchStatus, "pending");
  assert.equal(interrupted.transition, "interrupted");
  const invalid = await resumeRun(
    started.runId,
    fixture.stateDir,
    createFixtureRoleAdapter(FixtureBehavior.InvalidOutput),
  );
  assert.equal(invalid.transition, "committed");
  assert.equal(invalid.dispatchStatus, "invalid_output");
  const replay = await resumeRun(started.runId, fixture.stateDir);
  assert.equal(replay.transition, "finished");
  assert.equal(replay.dispatchStatus, "invalid_output");
});
