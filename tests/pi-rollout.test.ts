import assert from "node:assert/strict";
import { test } from "node:test";
import { simulate } from "./fixtures/pi-rollout.js";

const release = { release: "r1", rollout: "canary", environment: "fixture" };

test("the simulated watcher preserves the release and routes every health observation", async (t) => {
  for (const [observed, outcome, status] of [
    [true, "healthy", "completed"],
    [false, "unhealthy", "blocked"],
    [null, "inconclusive", "blocked"],
  ] as const) {
    const target = { ...release, observed };
    const result = await simulate(t, target);
    assert.equal(result.status, "completed");
    assert.ok(result.result);
    assert.deepEqual(result.result.observation, { ...target, outcome });
    assert.equal(result.result.status, status);
  }
});

test("a rollout with no release identity is refused before admission", async (t) => {
  await assert.rejects(
    simulate(t, { ...release, release: "", observed: false }),
    /Invalid simulated rollout/u,
  );
});

test("only the matching unhealthy rollout records a simulated rollback", async (t) => {
  const grant = { ...release, action: "rollback" } as const;
  const sample = { ...release, observed: false, grant };
  const injected = await simulate(t, sample);
  assert.equal(injected.result?.rollback, undefined);
  assert.deepEqual(injected.result?.observation, {
    ...release,
    observed: false,
    outcome: "unhealthy",
  });
  for (const mismatch of [{ release: "r2" }, { environment: "other" }, { rollout: "next" }]) {
    const denied = await simulate(t, { ...release, observed: false }, { ...grant, ...mismatch });
    assert.equal(denied.result?.status, "blocked");
    assert.equal(denied.result?.rollback, undefined);
  }
  for (const observed of [true, null]) {
    const untouched = await simulate(t, { ...release, observed }, grant);
    assert.equal(untouched.result?.rollback, undefined);
  }
  const result = await simulate(t, { ...release, observed: false }, grant);
  assert.equal(result.result?.status, "completed");
  assert.notEqual(result.result?.runId, injected.result?.runId);
  assert.deepEqual(result.result?.rollback?.grant, grant);
});
