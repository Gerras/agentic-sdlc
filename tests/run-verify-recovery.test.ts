import assert from "node:assert/strict";
import { test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { deliveryEntryRows, statusRun } from "./fixtures/run-cli.js";
import {
  queueVerify,
  resumeWithFault,
  returnedReceipt,
  stagingPaths,
} from "./fixtures/verify-cli-fault.js";

test("dropped PID and memory limits block Docker start without spending a Verify check", async (t) => {
  const queued = await queueVerify(t, "verify-dropped-limit");
  const { fixture, runId } = queued;
  const pending = deliveryEntryRows(fixture);
  for (const fault of ["missing-pids", "missing-memory"]) {
    const declined = resumeWithFault(queued, fault);
    assert.equal(declined.status, 1);
    assert.equal(
      declined.stderr.trim(),
      "Docker did not retain the qualified check resource limits",
    );
    assert.equal(Object.hasOwn((await statusRun(fixture, runId)).output, "verifyRetry"), false);
    assert.deepEqual(deliveryEntryRows(fixture), pending);
    assert.deepEqual(stagingPaths(fixture.stateDir), []);
  }
});

test("two startup refusals keep the allowance available for a healthy Docker run", async (t) => {
  const queued = await queueVerify(t, "verify-startup-refused");
  const { fixture, runId } = queued;
  const pending = deliveryEntryRows(fixture);
  for (const _retry of [1, 2]) {
    const declined = resumeWithFault(queued, "startup-refusal");
    assert.equal(declined.status, 1);
    assert.equal(declined.stderr.trim(), "Docker did not establish a completed Verify check");
    assert.equal(Object.hasOwn((await statusRun(fixture, runId)).output, "verifyRetry"), false);
    assert.deepEqual(deliveryEntryRows(fixture), pending);
  }
  const accepted = returnedReceipt(resumeWithFault(queued, "recover"));
  assert.equal(accepted.transition, "committed");
  assert.equal(deliveryEntryRows(fixture).filter(({ node_id }) => node_id === "review").length, 1);
});

test("a nonzero check exit confirmed by the daemon and TAP spends one allowance", async (t) => {
  const queued = await queueVerify(t, "verify-completed-failure");
  const failure = returnedReceipt(resumeWithFault(queued, "completed-failure"));
  assert.equal(failure.transition, "failed");
  assert.ok(isRecord(failure.verifyRetry));
  assert.equal(failure.verifyRetry.attemptsRemaining, 1);
  assert.equal(deliveryEntryRows(queued.fixture).length, 3);
});

test("a new runner definition preserves the accepted evidence and Review receipt on replay", async (t) => {
  const queued = await queueVerify(t, "verify-historical-runner");
  const accepted = returnedReceipt(resumeWithFault(queued, "recover"));
  assert.equal(accepted.transition, "committed");
  assert.ok(isRecord(accepted.deliveryVerification));
  const dispatches = deliveryEntryRows(queued.fixture);
  const replay = returnedReceipt(resumeWithFault(queued, "upgrade"));
  assert.equal(replay.transition, "committed");
  assert.deepEqual(replay.deliveryVerification, accepted.deliveryVerification);
  const recovered = deliveryEntryRows(queued.fixture);
  const review = dispatches.find(({ node_id }) => node_id === "review");
  assert.ok(review);
  assert.deepEqual(
    recovered.filter(({ cause_invocation_id }) => cause_invocation_id !== review.attempt_id),
    dispatches,
  );
  assert.equal(recovered.length, dispatches.length + 1);
});
