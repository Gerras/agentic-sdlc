import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { RequestConflictError, RunStore, type StartRecord } from "../src/store/run-store.js";

const input: StartRecord = {
  requestKey: "retained-key",
  fingerprint: "requested-inputs-digest",
  project: "/project",
  specRoot: "/project/openspec",
  change: "fix-export",
  initialStage: "plan",
  intakeJson: '{"status":"ready"}',
  manifestJson: '{"version":1,"inputDigest":"original"}',
};

const success = { status: "succeeded", resultJson: '{"outcome":"planned"}' } as const;

function openStores(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "sdlc-run-store-"));
  const database = join(directory, "runs.sqlite");
  const left = new RunStore(database);
  const right = new RunStore(database);
  t.after(() => {
    left.close();
    right.close();
    rmSync(database);
    rmdirSync(directory);
  });
  return { left, right };
}

test("replay preserves the original intake, intent and position through a UUID collision", (t) => {
  const { left, right } = openStores(t);
  assert.equal(left.ledgerId, right.ledgerId);
  const first = left.start(input);
  assert.equal(first.kind, "created");
  assert.equal(first.run.lease, null);
  assert.equal(first.run.intent.status, "pending");

  const replay = right.start({ ...input, intakeJson: "{}", manifestJson: "{}" });
  assert.deepEqual(replay, { kind: "replayed", run: first.run });
  assert.throws(
    () => right.lookupStart({ ...input, fingerprint: "changed" }),
    RequestConflictError,
  );
  assert.throws(() => right.start({ ...input, fingerprint: "changed" }), RequestConflictError);

  const nextId = "00000000-0000-4000-8000-000000000002";
  const candidates = [first.run.runId, nextId].values();
  const second = right.start(
    { ...input, requestKey: "new-key" },
    () => candidates.next().value ?? "",
  );
  assert.equal(second.kind, "created");
  assert.equal(second.run.runId, nextId);
  assert.equal(second.run.startSequence, first.run.startSequence + 1);
  assert.notEqual(second.run.intent.invocationId, first.run.intent.invocationId);

  left.withChangeRuns(input, (runs) => {
    assert.deepEqual(runs, [second.run, first.run]);
  });
});

test("a failed intent insert rolls back the request key, manifest and run together", (t) => {
  const { left, right } = openStores(t);
  assert.throws(() => left.start({ ...input, initialStage: "" }), /CHECK constraint failed/);
  assert.equal(right.lookupStart(input), undefined);
  assert.deepEqual(right.listRuns(input), []);
  const started = right.start(input);
  assert.equal(started.kind, "created");
  assert.equal(started.run.startSequence, 1);
  assert.equal(started.run.intent.status, "pending");
});

test("replacement fences the old writer and an invalid completion retains the new lease", (t) => {
  const { left, right } = openStores(t);
  const { run } = left.start(input);
  const alice = { ownerId: "alice", ownerPid: 123 };
  const bob = { ownerId: "bob", ownerPid: 456 };

  const first = left.acquire(run.runId, alice);
  assert.equal(first.kind, "acquired");
  assert.deepEqual(right.acquire(run.runId, bob), { kind: "busy", lease: first.lease });
  assert.deepEqual(right.acquire(run.runId, bob, { ...first.lease, ownerPid: bob.ownerPid }), {
    kind: "busy",
    lease: first.lease,
  });

  const replacement = right.acquire(run.runId, bob, first.lease);
  assert.equal(replacement.kind, "acquired");
  assert.equal(replacement.lease.generation, first.lease.generation + 1);
  assert.equal(left.release(first.lease), false);
  assert.equal(left.complete(first.lease, success), false);
  assert.deepEqual(left.acquire(run.runId, alice, first.lease), {
    kind: "busy",
    lease: replacement.lease,
  });

  assert.throws(
    () => right.complete(replacement.lease, { ...success, resultJson: "malformed" }),
    /CHECK constraint failed/,
  );
  assert.deepEqual(left.findRun(run.runId), { ...run, lease: replacement.lease });
  assert.equal(right.complete(replacement.lease, success), true);
  assert.equal(right.complete(replacement.lease, success), false);
  assert.deepEqual(left.acquire(run.runId, alice), { kind: "finished" });
  assert.deepEqual(left.findRun(run.runId), { ...run, intent: { ...run.intent, ...success } });
});

test("releasing an interrupted fixture preserves the initial intent under the same UUID", (t) => {
  const { left, right } = openStores(t);
  const { run } = left.start(input);
  const owner = { ownerId: "retry", ownerPid: 123 };
  const first = left.acquire(run.runId, owner);
  assert.equal(first.kind, "acquired");
  assert.equal(left.release(first.lease), true);
  assert.deepEqual(right.findRun(run.runId), run);

  const retry = right.acquire(run.runId, owner);
  assert.equal(retry.kind, "acquired");
  assert.equal(retry.lease.generation, first.lease.generation + 1);
  assert.equal(left.complete(first.lease, success), false);
  const invalid = {
    status: "invalid_output",
    resultJson: '{"diagnostic":"unexpected outcome"}',
  } as const;
  assert.equal(right.complete(retry.lease, invalid), true);
  assert.deepEqual(left.lookupStart(input)?.intent, { ...run.intent, ...invalid });
});
