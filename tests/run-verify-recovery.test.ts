import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { deliveryEntryRows, resumeRun, statusRun } from "./fixtures/run-cli.js";
import { queueImplement, runCli } from "./fixtures/run-implement.js";

/** Commits the existing fixture stages through the CLI, leaving the Verify invocation pending. */
async function queueVerify(t: TestContext, name: string) {
  const { fixture, started } = await queueImplement(t, name);
  const { transition } = await resumeRun(fixture, started.runId);
  assert.equal(transition, "committed");
  return { fixture, runId: started.runId };
}

/** Runs the normal Verify CLI with an injected Docker condition or historical runner upgrade. */
function resumeWithFault(
  { fixture, runId }: Awaited<ReturnType<typeof queueVerify>>,
  fault: string,
) {
  const preload = new URL(`./fixtures/verify-docker-preload.js?fault=${fault}`, import.meta.url)
    .href;
  const command = ["resume"];
  if (fault !== "upgrade") {
    command.push(
      "--docker-cli",
      process.env.SDLC_TEST_DOCKER_CLI ?? process.execPath,
      "--docker-context",
      process.env.SDLC_TEST_DOCKER_CONTEXT ?? "default",
    );
  }
  return runCli(fixture, runId, command, ["--import", preload]);
}

/** Reads the normal JSON receipt after a successful CLI resume. */
function returnedReceipt(response: ReturnType<typeof resumeWithFault>) {
  assert.equal(response.status, 0, response.stderr);
  const result: unknown = JSON.parse(response.stdout);
  assert.ok(isRecord(result));
  return result;
}

/** Lists only the private staging paths owned by Verify. */
function stagingPaths(directory: string) {
  return readdirSync(directory)
    .filter((name) => name.startsWith("agentic-fixture-verify-"))
    .map((name) => join(directory, name));
}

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
  assert.equal(replay.transition, "finished");
  assert.deepEqual(replay.deliveryVerification, accepted.deliveryVerification);
  assert.deepEqual(deliveryEntryRows(queued.fixture), dispatches);
});

test("fresh CLI recovery clears owned staging after an exit before Docker create", async (t) => {
  const queued = await queueVerify(t, "verify-staging-interrupted");
  const { fixture, runId } = queued;
  const pending = deliveryEntryRows(fixture);
  const interrupted = resumeWithFault(queued, "interrupt");
  assert.equal(interrupted.status, 74, interrupted.stderr);
  const roots = stagingPaths(fixture.stateDir);
  assert.equal(roots.length, 1);
  const [root] = roots;
  assert.ok(root);
  const marker = join(root, "owner.json");
  const savedClaim = readFileSync(marker, "utf8");
  assert.match(
    readFileSync(join(root, "candidate", "src", "export.ts"), "utf8"),
    /quantity \?\? 0/u,
  );
  const leftover = join(root, "candidate", "stale-marker.txt");
  writeFileSync(leftover, "stale");

  writeFileSync(marker, savedClaim.replace(/"ledgerId":"[^"]+"/u, '"ledgerId":"foreign"'));
  const refused = resumeWithFault(queued, "recover");
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr.trim(), "Verify staging ownership or Docker socket does not match");
  assert.equal(readFileSync(leftover, "utf8"), "stale");
  writeFileSync(marker, savedClaim);

  const accepted = returnedReceipt(resumeWithFault(queued, "recover"));
  assert.equal(accepted.runId, runId);
  assert.equal(accepted.transition, "committed");
  assert.deepEqual(stagingPaths(fixture.stateDir), []);
  assert.equal(deliveryEntryRows(fixture).length, pending.length + 1);
});
