import assert from "node:assert/strict";
import { test } from "node:test";
import { openExistingRun } from "../src/controller/runs/local-state.js";
import { digestRecord } from "../src/controller/runs/manifest-digest.js";
import { prepareRunStage } from "../src/controller/runs/stage-dispatch.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";
import { createRunFixture, startRun } from "./fixtures/run-cli.js";

test("the planner receives the sealed run's requirements through the controller dispatch boundary", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false));
  const started = await startRun(fixture, "sealed-dispatch");
  const { run, store } = await openExistingRun(started.runId, fixture.stateDir);
  try {
    const identity = { runId: run.runId, nodeId: "plan", attemptId: "plan-1" };
    const active = { ...identity, selection: { kind: "entry", entryId: "plan" } } as const;
    const unexpectedRead = () => assert.fail("Planner entry must resolve from sealed intake");
    const reader = {
      readArtifact: unexpectedRead,
      readAcceptedAttempt: unexpectedRead,
      readImport: unexpectedRead,
    };
    const prepared = await prepareRunStage(run, active, identity, reader);
    assert.ok("scenarios" in started.output && Array.isArray(started.output.scenarios));
    assert.ok(started.output.scenarios.length > 0);
    assert.deepEqual(prepared.invocation.inputs.requirements, {
      type: "requirements@1",
      digest: digestRecord({ scenarios: started.output.scenarios }),
    });
    assert.equal(prepared.cause, undefined);
    await assert.rejects(
      prepareRunStage(run, { ...active, runId: "other" }, identity, reader),
      /sealed run/,
    );
    for (const mismatch of [
      { project: "different-project" },
      { specRoot: "different-openspec-root" },
      { change: "different-change" },
    ]) {
      await assert.rejects(
        prepareRunStage({ ...run, ...mismatch }, active, identity, reader),
        /manifest does not match the run's project and change/,
      );
    }
  } finally {
    await store.close();
  }
});
