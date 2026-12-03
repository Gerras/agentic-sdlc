import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { IntentStatus } from "../src/store/run-store.js";
import {
  acquireEntryLease,
  assertEntry,
  entryDispatch,
  entryLedger,
  entryStart,
  successfulIntake,
} from "./fixtures/run-entry-dispatch.js";

test("a stale lease cannot create an entry and a failed insert rolls back the result and lease", async (t) => {
  const { open, path } = entryLedger(t);
  const left = await open();
  const peer = await open();
  const { run } = await left.start(entryStart);
  const cause = run.intent.invocationId;
  const stale = await acquireEntryLease(left, run.runId, "stale");
  const current = await acquireEntryLease(peer, run.runId, "current", stale);
  const entry = entryDispatch(run.runId);

  assert.equal(await left.complete(stale, successfulIntake, entry), false);
  assert.equal(await peer.findEntryDispatch(run.runId, cause), undefined);

  {
    using database = new DatabaseSync(path);
    database.exec(`
      CREATE TRIGGER refuse_entry BEFORE INSERT ON workflow_dispatch_intents
      BEGIN SELECT RAISE(ABORT, 'forced entry insert failure'); END;
    `);
  }
  await assert.rejects(
    () => peer.complete(current, successfulIntake, entry),
    /workflowDispatchIntent\.create/u,
  );
  assert.deepEqual(await left.findRun(run.runId), { ...run, lease: current });
  assert.equal(await left.findEntryDispatch(run.runId, cause), undefined);
  {
    using database = new DatabaseSync(path);
    database.exec("DROP TRIGGER refuse_entry");
  }

  assert.equal(await peer.complete(current, successfulIntake, entry), true);
  assert.equal(await left.complete(current, successfulIntake, entry), false);
  const reopened = await open();
  assert.deepEqual(await reopened.findRun(run.runId), {
    ...run,
    intent: { ...run.intent, ...successfulIntake },
  });
  assertEntry(await reopened.findEntryDispatch(run.runId, cause), entry);
});

test("only a successful current cause can schedule a distinct attempt in its own run", async (t) => {
  const ledger = entryLedger(t);
  const store = await ledger.open();
  const { run } = await store.start(entryStart);
  const cause = run.intent.invocationId;
  const lease = await acquireEntryLease(store, run.runId, "current");
  const entry = entryDispatch(run.runId);
  await assert.rejects(
    () => store.ensureEntryDispatch(run.runId, cause, entry),
    /no successful initial intent/iu,
  );
  const failed = { status: IntentStatus.failed, resultJson: "{}" };
  await assert.rejects(
    () => store.complete(lease, failed, entry),
    /only a successful initial intent/iu,
  );
  for (const invalid of [entryDispatch(randomUUID()), entryDispatch(run.runId, cause)]) {
    await assert.rejects(
      () => store.complete(lease, successfulIntake, invalid),
      /distinct attempt in its cause's run/u,
    );
  }
  assert.deepEqual(await store.findRun(run.runId), { ...run, lease });
  assert.equal(await store.findEntryDispatch(run.runId, cause), undefined);

  assert.equal(await store.complete(lease, failed), true);
  await assert.rejects(
    () => store.ensureEntryDispatch(run.runId, cause, entry),
    /no successful initial intent/iu,
  );
  assert.equal(await store.findEntryDispatch(run.runId, cause), undefined);
});

test("entry admission reads decisions committed while the intake lease was held", async (t) => {
  const { open } = entryLedger(t);
  const store = await open();
  const peer = await open();
  const { run } = await store.start(entryStart);
  const lease = await acquireEntryLease(store, run.runId, "observer");
  const entry = entryDispatch(run.runId);
  const event = '{"decision":"hold"}';

  assert.equal(run.policyEvents.length, 0);
  await peer.appendPolicyEvent(run.runId, 0, event);
  const completed = {
    ...run,
    intent: { ...run.intent, ...successfulIntake },
    policyEvents: [event],
  };
  const accepted = await store.complete(lease, successfulIntake, async (snapshot, existing) => {
    assert.deepEqual(snapshot, completed);
    assert.equal(existing, undefined);
    return snapshot.policyEvents.includes(event) ? undefined : entry;
  });

  assert.equal(accepted, true);
  assert.deepEqual(await peer.findRun(run.runId), completed);
  assert.equal(await peer.findEntryDispatch(run.runId, run.intent.invocationId), undefined);
});

test("entry reconciliation uses the current policy and preserves a matching existing row", async (t) => {
  const { open } = entryLedger(t);
  const store = await open();
  const peer = await open();
  const { run } = await store.start(entryStart);
  const cause = run.intent.invocationId;
  const lease = await acquireEntryLease(store, run.runId, "observer");
  const entry = entryDispatch(run.runId);
  const event = '{"decision":"allow"}';

  assert.equal(await store.complete(lease, successfulIntake), true);
  await peer.appendPolicyEvent(run.runId, 0, event);
  const recovered = await store.reconcileEntryDispatch(
    run.runId,
    cause,
    async (snapshot, existing) => {
      assert.deepEqual(snapshot.policyEvents, [event]);
      assert.equal(existing, undefined);
      return entry;
    },
  );
  assertEntry(recovered, entry);

  const replayed = await peer.reconcileEntryDispatch(run.runId, cause, async (_, existing) => {
    assertEntry(existing, entry);
    return entry;
  });
  assertEntry(replayed, entry);
  await assert.rejects(
    () => store.reconcileEntryDispatch(run.runId, cause, async () => undefined),
    /has different inputs/u,
  );
  await assert.rejects(
    () =>
      store.reconcileEntryDispatch(run.runId, cause, async () => ({
        ...entry,
        invocation: { ...entry.invocation, attemptId: "changed-attempt" },
      })),
    /has different inputs/u,
  );
  assertEntry(await peer.findEntryDispatch(run.runId, cause), entry);
});

test("repairing a missing entry rejects a foreign cause and a conflicting replay", async (t) => {
  const { open } = entryLedger(t);
  const left = await open();
  const peer = await open();
  const first = (await left.start(entryStart)).run;
  const second = (await left.start({ ...entryStart, requestKey: "second" })).run;
  for (const run of [first, second]) {
    const lease = await acquireEntryLease(left, run.runId, "current");
    assert.equal(await left.complete(lease, successfulIntake), true);
  }
  const cause = first.intent.invocationId;
  const entry = entryDispatch(first.runId);
  await assert.rejects(
    () => left.ensureEntryDispatch(second.runId, cause, entryDispatch(second.runId)),
    /no successful initial intent/iu,
  );
  await Promise.all([
    left.ensureEntryDispatch(first.runId, cause, entry),
    peer.ensureEntryDispatch(first.runId, cause, entry),
  ]);
  await assert.rejects(
    () => peer.ensureEntryDispatch(first.runId, cause, { ...entry, entryId: "another-entry" }),
    /has different inputs/u,
  );
  assertEntry(await left.findEntryDispatch(first.runId, cause), entry);
  assert.equal(await peer.findEntryDispatch(second.runId, second.intent.invocationId), undefined);
});

test("a damaged entry row or unsuccessful cause fails closed during recovery", async (t) => {
  const { open, path } = entryLedger(t);
  const store = await open();
  const { run } = await store.start(entryStart);
  const cause = run.intent.invocationId;
  const entry = entryDispatch(run.runId);
  const lease = await acquireEntryLease(store, run.runId, "current");
  assert.equal(await store.complete(lease, successfulIntake, entry), true);

  using database = new DatabaseSync(path);
  const edit = database.prepare(
    "UPDATE workflow_dispatch_intents SET invocation_json = ? WHERE run_id = ?",
  );
  edit.run(JSON.stringify({ ...entry.invocation, nodeId: "unknown" }), run.runId);
  const recover = () => store.findEntryDispatch(run.runId, cause);
  await assert.rejects(recover, /does not match its invocation identity/u);
  await assert.rejects(
    () => store.ensureEntryDispatch(run.runId, cause, entry),
    /does not match its invocation identity/u,
  );
  edit.run(JSON.stringify(entry.invocation), run.runId);
  assertEntry(await recover(), entry);

  database.prepare("UPDATE initial_intents SET status = 'failed' WHERE run_id = ?").run(run.runId);
  await assert.rejects(recover, /no successful initial intent/iu);
});
