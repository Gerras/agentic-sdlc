import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { artifactDigest } from "../v2/bindings.js";
import { requireJudgments } from "../v2/rollout-judge.js";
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
    const [first, second] = result.result.judgments;
    assert.equal(result.result.judgments.length, 2);
    assert.ok(first && second);
    assert.equal(first.outcome, second.outcome);
    assert.deepEqual([first.site, second.site], ["primary", "confirm"]);
    assert.notEqual(first.invocation, second.invocation);
    assert.notEqual(first.callId, second.callId);
    assert.notEqual(first.binding, second.binding);
    const { runId, owner, invocationId, observation, spent } = result.result;
    const watched = { runId, owner, invocationId, observation, spent };
    assert.throws(() => requireJudgments(watched, [], ["primary"]), /Missing earlier/u);
    assert.throws(
      () => requireJudgments(watched, [second, first], ["primary", "confirm"]),
      /Stale earlier/u,
    );
    assert.throws(
      () => requireJudgments({ ...watched, runId: randomUUID() }, [first], ["primary"]),
      /Stale earlier/u,
    );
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

test("a new outer entry renews only the inner allowance, retaining all prior calls", async (t) => {
  const result = await simulate(t, { ...release, observed: null }, undefined, [null, null, true]);
  assert.ok(result.result);
  const { traversals, judgments, status, observation } = result.result;
  assert.equal(status, "completed");
  assert.equal(observation.outcome, "healthy");
  assert.deepEqual(
    traversals.map(({ loop, activation }) => [loop, activation]),
    [
      ["recheck", 1],
      ["observe-again", 1],
      ["recheck", 2],
    ],
  );
  const calls = [...traversals.flatMap((item) => item.judgments), ...judgments];
  assert.deepEqual(
    calls.map(({ site }) => site),
    ["primary", "primary", "confirm", "primary", "primary", "confirm"],
  );
  assert.equal(new Set(calls.map(({ callId }) => callId)).size, calls.length);
  assert.equal(new Set(calls.map(({ invocation }) => invocation)).size, calls.length);
  const [first] = traversals;
  assert.ok(first);
  const observations = [...traversals.map(({ watched }) => watched), result.result];
  assert.equal(new Set(observations.map((item) => item.invocationId)).size, observations.length);
  assert.deepEqual(
    observations.map((item) => item.invocationId.split(":")[1]),
    ["watch", "primary", "watch", "primary"],
  );
  assert.equal(observations[1]?.priorObservation, artifactDigest(first.watched));
  assert.throws(
    () => requireJudgments(first.watched, first.judgments, ["primary"]),
    /Stale earlier/u,
  );
});

test("a depleted run or loop stops at its own header without another charge", async (t) => {
  for (const [limit, header] of [
    [1, "watch"],
    [2, "primary"],
    [3, "watch"],
  ] as const) {
    const result = await simulate(
      t,
      { ...release, observed: null },
      undefined,
      [null, null, null, true],
      limit,
    );
    assert.ok(result.result);
    assert.equal(result.result.status, "escalated");
    assert.equal(result.result.exhaustedHeader, header);
    assert.equal(result.result.traversals.length, limit);
    assert.equal(result.result.observation.outcome, "inconclusive");
    assert.equal(result.result.rollback, undefined);
  }
});
