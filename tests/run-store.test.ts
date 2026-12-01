import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  AcquireOutcomeKind,
  RequestConflictError,
  RunStore,
  StartOutcomeKind,
  type StartRecord,
} from "../src/store/run-store.js";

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

async function openStores(t: TestContext, { useAlias = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "sdlc-run-store-"));
  const state = join(directory, "state");
  const alias = useAlias ? join(directory, "alias") : state;
  const stores: RunStore[] = [];
  t.after(async () => {
    for (const store of stores) {
      await store.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });
  mkdirSync(state);
  if (useAlias) {
    symlinkSync(state, alias, "junction");
  }
  const open = async (path: string) => {
    const store = await RunStore.open(join(path, "runs.sqlite"));
    stores.push(store);
    return store;
  };
  const [left, right] = await Promise.all([open(state), open(alias)]);
  return { left, right };
}

test("replay preserves the original intake, intent and position through a UUID collision", async (t) => {
  const { left, right } = await openStores(t);
  assert.equal(left.ledgerId, right.ledgerId);
  const first = await left.start(input);
  assert.equal(first.kind, "created");
  assert.equal(first.run.lease, null);
  assert.equal(first.run.intent.status, "pending");

  const replay = await right.start({ ...input, intakeJson: "{}", manifestJson: "{}" });
  assert.deepEqual(replay, { kind: "replayed", run: first.run });
  await assert.rejects(
    () => right.lookupStart({ ...input, fingerprint: "changed" }),
    RequestConflictError,
  );
  await assert.rejects(
    () => right.start({ ...input, fingerprint: "changed" }),
    RequestConflictError,
  );

  const nextId = "00000000-0000-4000-8000-000000000002";
  const candidates = [first.run.runId, nextId].values();
  const second = await right.start(
    { ...input, requestKey: "new-key" },
    () => candidates.next().value ?? "",
  );
  assert.equal(second.kind, "created");
  assert.equal(second.run.runId, nextId);
  assert.equal(second.run.startSequence, first.run.startSequence + 1);
  assert.notEqual(second.run.intent.invocationId, first.run.intent.invocationId);

  await left.withChangeRuns(input, (runs) => {
    assert.deepEqual(runs, [second.run, first.run]);
  });
});

test("a failed intent insert rolls back the request key, manifest and run together", async (t) => {
  const { left, right } = await openStores(t);
  await assert.rejects(() => left.start({ ...input, initialStage: "" }), /CHECK constraint failed/);
  assert.equal(await right.lookupStart(input), undefined);
  assert.deepEqual(await right.listRuns(input), []);
  const started = await right.start(input);
  assert.equal(started.kind, "created");
  assert.equal(started.run.startSequence, 1);
  assert.equal(started.run.intent.status, "pending");
});

test("replacement fences the old writer and an invalid completion retains the new lease", async (t) => {
  const { left, right } = await openStores(t);
  const { run } = await left.start(input);
  const alice = { ownerId: "alice", ownerPid: 123 };
  const bob = { ownerId: "bob", ownerPid: 456 };

  const first = await left.acquire(run.runId, alice);
  assert.equal(first.kind, "acquired");
  assert.deepEqual(await right.acquire(run.runId, bob), { kind: "busy", lease: first.lease });
  assert.deepEqual(
    await right.acquire(run.runId, bob, { ...first.lease, ownerPid: bob.ownerPid }),
    {
      kind: "busy",
      lease: first.lease,
    },
  );

  const replacement = await right.acquire(run.runId, bob, first.lease);
  assert.equal(replacement.kind, "acquired");
  assert.equal(replacement.lease.generation, first.lease.generation + 1);
  assert.equal(await left.release(first.lease), false);
  assert.equal(await left.complete(first.lease, success), false);
  assert.deepEqual(await left.acquire(run.runId, alice, first.lease), {
    kind: "busy",
    lease: replacement.lease,
  });

  await assert.rejects(
    () => right.complete(replacement.lease, { ...success, resultJson: "malformed" }),
    /CHECK constraint failed/,
  );
  assert.deepEqual(await left.findRun(run.runId), { ...run, lease: replacement.lease });
  assert.equal(await right.complete(replacement.lease, success), true);
  assert.equal(await right.complete(replacement.lease, success), false);
  assert.deepEqual(await left.acquire(run.runId, alice), { kind: "finished" });
  assert.deepEqual(await left.findRun(run.runId), {
    ...run,
    intent: { ...run.intent, ...success },
  });
});

test("releasing an interrupted fixture preserves the initial intent under the same UUID", async (t) => {
  const { left, right } = await openStores(t);
  const { run } = await left.start(input);
  const owner = { ownerId: "retry", ownerPid: 123 };
  const first = await left.acquire(run.runId, owner);
  assert.equal(first.kind, "acquired");
  assert.equal(await left.release(first.lease), true);
  assert.deepEqual(await right.findRun(run.runId), run);

  const retry = await right.acquire(run.runId, owner);
  assert.equal(retry.kind, "acquired");
  assert.equal(retry.lease.generation, first.lease.generation + 1);
  assert.equal(await left.complete(first.lease, success), false);
  const invalid = {
    status: "invalid_output",
    resultJson: '{"diagnostic":"unexpected outcome"}',
  } as const;
  assert.equal(await right.complete(retry.lease, invalid), true);
  assert.deepEqual((await left.lookupStart(input))?.intent, { ...run.intent, ...invalid });
});

test("concurrent clients through directory aliases agree on the start and writer", async (t) => {
  const { left, right } = await openStores(t, { useAlias: true });
  const starts = await Promise.all([left.start(input), right.start(input)]);
  const created = starts.find(({ kind }) => kind === StartOutcomeKind.Created);
  assert.ok(created);
  assert.deepEqual(starts.find(({ kind }) => kind === StartOutcomeKind.Replayed)?.run, created.run);
  assert.deepEqual(await left.listRuns(input), [created.run]);

  const { runId } = created.run;
  const claims = await Promise.all([
    left.acquire(runId, { ownerId: "alice", ownerPid: 123 }),
    right.acquire(runId, { ownerId: "bob", ownerPid: 456 }),
  ]);
  const acquired = claims.find((claim) => claim.kind === AcquireOutcomeKind.Acquired);
  assert.ok(acquired);
  assert.deepEqual(
    claims.find((claim) => claim.kind === AcquireOutcomeKind.Busy)?.lease,
    acquired.lease,
  );
  assert.equal(acquired.lease.generation, 1);
});
