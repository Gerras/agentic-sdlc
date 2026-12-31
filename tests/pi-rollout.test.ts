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
