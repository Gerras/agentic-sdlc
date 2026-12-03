import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  assertEntry,
  entryDispatch,
  entryLedger,
  entryStart,
  successfulIntake,
} from "./fixtures/run-entry-dispatch.js";

const oldMigrations = [
  new URL("../src/store/migrations/001-run-store.sql", import.meta.url),
  new URL("../src/store/migrations/002-policy-events.sql", import.meta.url),
];
const policyEvent = '{"kind":"existing-event"}';

function seedV2(path: string, completedRun: string, pendingRun: string): string {
  using database = new DatabaseSync(path);
  for (const file of oldMigrations) {
    database.exec(readFileSync(file, "utf8"));
  }
  const ledgerId = randomUUID();
  database.prepare("INSERT INTO run_store VALUES (1, ?)").run(ledgerId);
  const insertRun = database.prepare(`
    INSERT INTO runs (run_id, request_key, fingerprint, project, spec_root, change_id,
      intake_json, manifest_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertIntent = database.prepare("INSERT INTO initial_intents VALUES (?, ?, ?, ?, ?)");
  for (const runId of [completedRun, pendingRun]) {
    insertRun.run(
      runId,
      runId,
      entryStart.fingerprint,
      entryStart.project,
      entryStart.specRoot,
      entryStart.change,
      entryStart.intakeJson,
      entryStart.manifestJson,
    );
    const completed = runId === completedRun;
    insertIntent.run(
      runId,
      `${runId}:initial`,
      entryStart.initialStage,
      completed ? successfulIntake.status : "pending",
      completed ? successfulIntake.resultJson : null,
    );
  }
  database.prepare("INSERT INTO policy_events VALUES (?, 1, ?)").run(completedRun, policyEvent);
  assert.partialDeepStrictEqual(database.prepare("PRAGMA user_version").get(), { user_version: 2 });
  return ledgerId;
}

test("a populated v2 ledger preserves prior rows and can recover an entry on explicit resume", async (t) => {
  const { path, open } = entryLedger(t);
  const completedRun = randomUUID();
  const pendingRun = randomUUID();
  const ledgerId = seedV2(path, completedRun, pendingRun);
  const store = await open();
  assert.equal(store.ledgerId, ledgerId);
  const [pending, completed] = await store.listRuns(entryStart);
  const cause = `${completedRun}:initial`;
  assert.partialDeepStrictEqual(pending, {
    runId: pendingRun,
    startSequence: 2,
    intent: { status: "pending", invocationId: `${pendingRun}:initial` },
  });
  assert.partialDeepStrictEqual(completed, {
    runId: completedRun,
    startSequence: 1,
    intakeJson: entryStart.intakeJson,
    manifestJson: entryStart.manifestJson,
    intent: { ...successfulIntake, invocationId: cause },
    policyEvents: [policyEvent],
  });
  assert.equal(await store.findEntryDispatch(completedRun, cause), undefined);

  const entry = entryDispatch(completedRun);
  await store.ensureEntryDispatch(completedRun, cause, entry);
  const peer = await open();
  assertEntry(await peer.findEntryDispatch(completedRun, cause), entry);
  assert.deepEqual(await peer.listRuns(entryStart), [pending, completed]);

  using database = new DatabaseSync(path);
  assert.partialDeepStrictEqual(database.prepare("PRAGMA user_version").get(), { user_version: 3 });
  const insert = database.prepare(`
    INSERT INTO workflow_dispatch_intents (run_id, cause_invocation_id, node_id, attempt_id,
      invocation_json) VALUES (?, ?, ?, ?, ?)
  `);
  const insertRow = (runId: string, causeId: string, attemptId: string) =>
    insert.run(
      runId,
      causeId,
      entry.invocation.nodeId,
      attemptId,
      JSON.stringify(entryDispatch(runId, attemptId).invocation),
    );
  assert.throws(
    () => insertRow(completedRun, cause, "another-attempt"),
    /UNIQUE constraint failed/u,
  );
  assert.throws(
    () => insertRow(completedRun, "another-cause", entry.invocation.attemptId),
    /UNIQUE constraint failed/u,
  );
  assert.throws(
    () => insertRow(randomUUID(), "another-cause", "another-attempt"),
    /FOREIGN KEY constraint failed/u,
  );
});
