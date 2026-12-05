import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deliveryEntryRows, statusRun } from "./fixtures/run-cli.js";
import {
  queueVerify,
  resumeWithFault,
  returnedReceipt,
  stagingPaths,
} from "./fixtures/verify-cli-fault.js";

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

  const otherSocket = resumeWithFault(queued, "different-socket");
  assert.equal(otherSocket.status, 1);
  assert.equal(
    otherSocket.stderr.trim(),
    "Verify staging ownership or Docker socket does not match",
  );
  assert.equal(readFileSync(leftover, "utf8"), "stale");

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

test("an unavailable original socket leaves a fresh Verify free to use a healthy context", async (t) => {
  const queued = await queueVerify(t, "verify-offline-context");
  const { fixture, runId } = queued;
  const pending = deliveryEntryRows(fixture);
  const declined = resumeWithFault(queued, "offline-context");
  assert.equal(declined.status, 1);
  assert.match(declined.stderr, /could not locate the qualification container/u);
  assert.equal(Object.hasOwn((await statusRun(fixture, runId)).output, "verifyRetry"), false);
  assert.deepEqual(stagingPaths(fixture.stateDir), []);
  assert.deepEqual(deliveryEntryRows(fixture), pending);

  const accepted = returnedReceipt(resumeWithFault(queued, "recover"));
  assert.equal(accepted.runId, runId);
  assert.equal(accepted.transition, "committed");
  assert.equal(deliveryEntryRows(fixture).filter(({ node_id }) => node_id === "review").length, 1);
});

test("a stop before owner bytes are written leaves a recoverable unpublished claim", async (t) => {
  const queued = await queueVerify(t, "verify-owner-write-interrupted");
  const { fixture, runId } = queued;
  const interrupted = resumeWithFault(queued, "interrupt-owner");
  assert.equal(interrupted.status, 75, interrupted.stderr);
  const roots = stagingPaths(fixture.stateDir);
  assert.equal(roots.length, 1);
  const [root] = roots;
  assert.ok(root);
  const temporary = join(root, "owner.json.pending");
  assert.deepEqual(readdirSync(root), ["owner.json.pending"]);
  assert.equal(statSync(temporary).size, 0);

  writeFileSync(temporary, "foreign claim");
  const declined = resumeWithFault(queued, "recover");
  assert.equal(declined.status, 1);
  assert.equal(declined.stderr.trim(), "Verify staging has a foreign claim temporary");
  assert.equal(readFileSync(temporary, "utf8"), "foreign claim");
  writeFileSync(temporary, "");

  const accepted = returnedReceipt(resumeWithFault(queued, "recover"));
  assert.equal(accepted.runId, runId);
  assert.equal(accepted.transition, "committed");
  assert.deepEqual(stagingPaths(fixture.stateDir), []);
  assert.equal(deliveryEntryRows(fixture).filter(({ node_id }) => node_id === "review").length, 1);
});

test("the read-only Docker mounts accept an external state path containing a comma", async (t) => {
  const queued = await queueVerify(t, "verify-comma-state", "state, archive");
  const accepted = returnedReceipt(resumeWithFault(queued, "comma-state"));
  assert.equal(accepted.runId, queued.runId);
  assert.equal(accepted.transition, "committed");
  assert.deepEqual(stagingPaths(queued.fixture.stateDir), []);
  assert.equal(
    deliveryEntryRows(queued.fixture).filter(({ node_id }) => node_id === "review").length,
    1,
  );
});
