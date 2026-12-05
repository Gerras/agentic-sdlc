import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createFixturePlanner } from "../src/adapters/fixture-planner.js";
import { advanceDelivery } from "../src/controller/runs/advance-delivery.js";
import { digestBytes } from "../src/controller/runs/manifest-digest.js";
import { inspectRunPolicy } from "../src/controller/runs/policy-command.js";
import { RunStore } from "../src/store/run-store.js";
import { resumeRun, runRows } from "./fixtures/run-cli.js";
import { assertPlanCheckpoint, planCheckpointRows, queuePlan } from "./fixtures/run-plan.js";

test("identical Plan result replay is idempotent and conflicting replay preserves the accepted result", async (t) => {
  const queued = await queuePlan(t, "replay-plan-result");
  const { fixture, started, invocation } = queued;
  assert.equal((await resumeRun(fixture, started.runId)).transition, "committed");
  const { checkpoint } = assertPlanCheckpoint(queued);
  const runs = runRows(fixture);
  const store = await RunStore.open(join(fixture.stateDir, "runs.sqlite"));
  try {
    const saved = await store.stages.findPlan(invocation);
    assert.ok(saved);
    const oldLease = {
      runId: started.runId,
      attemptId: invocation.attemptId,
      generation: 2,
      ownerId: "retired-planner",
      ownerPid: process.pid,
      grantDigest: "retired-grant",
    };
    const projectPolicy = () => assert.fail("Accepted replays must use the committed disposition");
    assert.equal(await store.stages.completePlan(oldLease, saved, projectPolicy), "replayed");

    const artifactBytes = Buffer.from(JSON.stringify({ requirementsDigest: "different" }));
    const plan = { type: "plan@1", digest: digestBytes(artifactBytes) };
    const conflict = {
      artifactBytes,
      result: { ...saved.result, outputs: { plan } },
      successor: { ...saved.successor, inputs: { ...saved.successor.inputs, plan } },
    };
    await assert.rejects(
      store.stages.completePlan(oldLease, conflict, projectPolicy),
      /conflicting plan result replay/iu,
    );
    assert.deepEqual(await store.stages.findPlan(invocation), saved);
  } finally {
    await store.close();
  }
  assert.deepEqual(planCheckpointRows(fixture), checkpoint);
  assert.deepEqual(runRows(fixture), runs);
  assert.equal((await resumeRun(fixture, started.runId)).transition, "finished");
});

test("a failed Implement insert rolls back the Plan acceptance and artifact", async (t) => {
  const queued = await queuePlan(t, "rollback-plan-result");
  const { fixture, started, pending } = queued;
  const path = join(fixture.stateDir, "runs.sqlite");
  {
    using database = new DatabaseSync(path);
    database.exec(`
      CREATE TRIGGER reject_implement BEFORE INSERT ON workflow_dispatch_intents
      WHEN NEW.node_id = 'implement'
      BEGIN
        SELECT RAISE(ABORT, 'test Implement insert failure');
      END;
    `);
  }
  await assert.rejects(resumeRun(fixture, started.runId), /workflowDispatchIntent\.create\(\)/u);
  assert.deepEqual(planCheckpointRows(fixture), pending);
  assert.partialDeepStrictEqual(runRows(fixture)[0], { owner_id: null, owner_pid: null });
  {
    using database = new DatabaseSync(path);
    database.exec("DROP TRIGGER reject_implement");
  }
  assert.equal((await resumeRun(fixture, started.runId)).transition, "committed");
  assertPlanCheckpoint(queued);
});

test("an escalation while the planner runs prevents it from accepting the result", async (t) => {
  const { fixture, started, pending } = await queuePlan(t, "escalate-during-plan");
  const store = await RunStore.open(join(fixture.stateDir, "runs.sqlite"));
  try {
    const observed = await store.findRun(started.runId);
    assert.ok(observed);
    const fixturePlanner = createFixturePlanner();
    const transition = await advanceDelivery(store, observed, undefined, {
      async invoke(invocation, signal) {
        const result = await fixturePlanner.invoke(invocation, signal);
        await inspectRunPolicy(started.runId, fixture.stateDir, {
          kind: "escalate",
          taskId: "1.1",
          reason: "Review the scope before accepting the plan",
        });
        return result;
      },
    });
    assert.equal(transition, "blocked");
    assert.deepEqual(planCheckpointRows(fixture), pending);
    assert.equal((await store.findRun(started.runId))?.lease, null);
  } finally {
    await store.close();
  }
});

test("a populated schema 3 ledger retains and executes its original pending Plan", async (t) => {
  const queued = await queuePlan(t, "upgrade-pending-plan");
  const { fixture, started, entry } = queued;
  const before = runRows(fixture)[0];
  const path = join(fixture.stateDir, "runs.sqlite");
  {
    using database = new DatabaseSync(path);
    // A pending Plan has no schema 4 or 5 rows. Restore the schema 3 layout around the run.
    database.exec(`
      DROP TABLE workflow_stage_results;
      DROP TABLE workflow_artifacts;
      DROP TABLE workflow_stage_failures;
      PRAGMA user_version = 3;
    `);
  }
  const resumed = await resumeRun(fixture, started.runId);
  assert.equal(resumed.transition, "committed");
  assert.equal(resumed.runId, started.runId);
  assert.partialDeepStrictEqual(resumed.output, { deliveryEntry: entry });
  assertPlanCheckpoint(queued);
  assert.deepEqual({ ...runRows(fixture)[0] }, { ...before, generation: 2 });
  using database = new DatabaseSync(path);
  assert.partialDeepStrictEqual(database.prepare("PRAGMA user_version").get(), { user_version: 6 });
});

test("schema 6 upgrades a schema 4 ledger with an accepted Plan and its successor", async (t) => {
  const queued = await queuePlan(t, "upgrade-accepted-plan");
  const { fixture, started } = queued;
  const { runId } = started;
  assert.equal((await resumeRun(fixture, runId)).transition, "committed");
  const { checkpoint, receipt } = assertPlanCheckpoint(queued);
  const runs = runRows(fixture);
  const path = join(fixture.stateDir, "runs.sqlite");
  {
    using database = new DatabaseSync(path);
    database.exec(`
      ALTER TABLE workflow_stage_results RENAME TO workflow_plan_results;
      DROP TABLE workflow_stage_failures;
      PRAGMA user_version = 4;
    `);
  }

  const resumed = await resumeRun(fixture, runId);
  assert.equal(resumed.transition, "finished");
  assert.partialDeepStrictEqual(resumed.output, { runId, deliveryPlan: receipt });
  assert.deepEqual(planCheckpointRows(fixture), checkpoint);
  assert.deepEqual(runRows(fixture), runs);
  using database = new DatabaseSync(path);
  assert.partialDeepStrictEqual(database.prepare("PRAGMA user_version").get(), { user_version: 6 });
});

test("schema 6 preserves accepted Plan receipts and earlier failures from schema 5", async (t) => {
  const queued = await queuePlan(t, "upgrade-plan-history");
  const { fixture, started, invocation } = queued;
  const { runId } = started;
  const path = join(fixture.stateDir, "runs.sqlite");
  const store = await RunStore.open(path);
  try {
    const run = await store.findRun(runId);
    assert.ok(run);
    const transition = await advanceDelivery(store, run, undefined, {
      /** Injects a transient planner exception before the successful retry. */
      invoke() {
        return Promise.reject(new Error("Test planner failure"));
      },
    });
    assert.equal(transition, "failed");
  } finally {
    await store.close();
  }
  assert.equal((await resumeRun(fixture, runId)).transition, "committed");
  const { checkpoint, receipt } = assertPlanCheckpoint(queued);
  const runs = runRows(fixture);
  const failures = [{ generation: 2, status: "failed" }];
  {
    using database = new DatabaseSync(path);
    database.exec(`
      ALTER TABLE workflow_stage_results RENAME TO workflow_plan_results;
      ALTER TABLE workflow_stage_failures RENAME TO workflow_plan_failures;
      PRAGMA user_version = 5;
    `);
  }

  const resumed = await resumeRun(fixture, runId);
  assert.equal(resumed.transition, "finished");
  assert.partialDeepStrictEqual(resumed.output, {
    runId,
    deliveryPlan: receipt,
    planRetry: { failures },
  });
  assert.deepEqual(planCheckpointRows(fixture), checkpoint);
  assert.deepEqual(runRows(fixture), runs);
  const reopened = await RunStore.open(path);
  try {
    assert.deepEqual(
      (await reopened.stages.readDeliveryStageHistory(invocation)).failures,
      failures,
    );
  } finally {
    await reopened.close();
  }
  using database = new DatabaseSync(path);
  assert.partialDeepStrictEqual(database.prepare("PRAGMA user_version").get(), { user_version: 6 });
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
});
