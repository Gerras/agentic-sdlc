import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createFixturePlanner } from "../src/adapters/fixture-planner.js";
import { advanceDelivery } from "../src/controller/runs/advance-delivery.js";
import { inspectRunPolicy } from "../src/controller/runs/policy-command.js";
import { RunStore } from "../src/store/run-store.js";
import { taskOne } from "./fixtures/intake-export.js";
import { resumeRun, runRows } from "./fixtures/run-cli.js";
import { assertPlanCheckpoint, planCheckpointRows, queuePlan } from "./fixtures/run-plan.js";

test("a narrower effective grant holds the original queued Plan before execution", async (t) => {
  const { fixture, started, entry, pending } = await queuePlan(t, "narrowed-plan-grant", {
    ...taskOne,
    writeScope: ["src/export.ts", "src/format.ts"],
  });
  const { runId } = started;
  const { policy } = await inspectRunPolicy(runId, fixture.stateDir, {
    kind: "observe",
    taskId: "1.1",
    scope: ["src/export.ts"],
    action: "edit",
  });
  assert.deepEqual(policy.eligibleTaskIds, ["1.1"]);
  assert.deepEqual(policy.tasks[0]?.prospectiveGrant?.scope, ["src/export.ts"]);
  const before = runRows(fixture);

  const held = await resumeRun(fixture, runId);
  assert.equal(held.transition, "blocked");
  assert.partialDeepStrictEqual(held.output, { deliveryEntry: entry });
  assert.deepEqual(runRows(fixture), before);
  assert.deepEqual(planCheckpointRows(fixture), pending);
});

test("reapproval during Plan execution changes the grant and requires a fresh call", async (t) => {
  const queued = await queuePlan(t, "reapproved-plan-grant");
  const { fixture, started, pending } = queued;
  const { runId } = started;
  const state = fixture.stateDir;
  const store = await RunStore.open(join(state, "runs.sqlite"));
  try {
    const observed = await store.findRun(runId);
    assert.ok(observed);
    const initial = (await inspectRunPolicy(runId, state)).policy.tasks[0]?.prospectiveGrant;
    assert.ok(initial);
    const planner = createFixturePlanner();
    let reapproved = false;
    const transition = await advanceDelivery(store, observed, undefined, {
      async invoke(invocation, signal) {
        const result = await planner.invoke(invocation, signal);
        const { policy } = await inspectRunPolicy(runId, state, {
          kind: "escalate",
          taskId: "1.1",
          reason: "Review the active grant",
        });
        const request = policy.tasks[0]?.approvalRequest;
        assert.ok(request);
        const approved = await inspectRunPolicy(runId, state, {
          kind: "approve",
          taskId: "1.1",
          requestKey: request.key,
        });
        const grant = approved.policy.tasks[0]?.prospectiveGrant;
        assert.ok(grant);
        assert.notEqual(grant.key, initial.key);
        assert.deepEqual(grant.scope, initial.scope);
        assert.deepEqual(approved.policy.eligibleTaskIds, ["1.1"]);
        reapproved = true;
        return result;
      },
    });
    assert.equal(reapproved, true);
    assert.equal(transition, "blocked");
    assert.deepEqual(planCheckpointRows(fixture), pending);
    assert.equal((await store.findRun(runId))?.lease, null);
  } finally {
    await store.close();
  }
  assert.equal((await resumeRun(fixture, runId)).transition, "committed");
  assertPlanCheckpoint(queued);
});
