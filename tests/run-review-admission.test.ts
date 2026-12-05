import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { deliveryEntryRows, resumeRun, runRows } from "./fixtures/run-cli.js";
import { runCli } from "./fixtures/run-implement.js";
import { queueReview, reviewRows } from "./fixtures/run-review.js";
import { returnedReceipt } from "./fixtures/verify-cli-fault.js";

const corrected = new URL("./fixtures/corrected-export-preload.js", import.meta.url).href;

test("low-risk Verify preserves the queued receipt without acquiring Review or spending repair", async (t) => {
  const { fixture, runId } = await queueReview(t, "review-low-risk", { risk: "low" });
  const pending = deliveryEntryRows(fixture);
  const before = runRows(fixture);
  const held = await resumeRun(fixture, runId);
  assert.equal(held.transition, "blocked");
  assert.partialDeepStrictEqual(held.output, {
    policy: {
      tasks: [{ id: "1.1", risk: "low", stages: ["plan", "implement", "verify", "accept"] }],
    },
  });
  assert.equal(Object.hasOwn(held.output, "deliveryReview"), false);
  assert.equal(Object.hasOwn(held.output, "reviewRetry"), false);
  assert.deepEqual(runRows(fixture), before);
  assert.deepEqual(deliveryEntryRows(fixture), pending);
  assert.deepEqual(reviewRows(join(fixture.stateDir, "runs.sqlite")), []);
});

test("Review of a corrected producer records no missing-value finding or repair", async (t) => {
  const { fixture, runId } = await queueReview(t, "review-corrected-export", {
    correctedCandidate: true,
  });
  const pending = deliveryEntryRows(fixture);
  const previousGeneration = runRows(fixture)[0]?.generation;
  assert.ok(typeof previousGeneration === "number");
  const result = returnedReceipt(runCli(fixture, runId, ["resume"], ["--import", corrected]));
  assert.equal(result.transition, "blocked");
  assert.equal(Object.hasOwn(result, "deliveryReview"), false);
  assert.equal(Object.hasOwn(result, "reviewRetry"), false);
  const [run] = runRows(fixture);
  assert.equal(run?.generation, previousGeneration + 1);
  assert.equal(run?.owner_id, null);
  assert.deepEqual(deliveryEntryRows(fixture), pending);
  assert.deepEqual(reviewRows(join(fixture.stateDir, "runs.sqlite")), []);
});
