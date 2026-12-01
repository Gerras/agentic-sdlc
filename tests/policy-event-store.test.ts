import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { promisify } from "node:util";
import { PolicyVersionConflictError, RunStore, type StartRecord } from "../src/store/run-store.js";

const exec = promisify(execFile);
const subprocessTimeoutMs = 30_000;
const firstEvent = '{"value":"first"}';
const secondEvent = '{"value":"second"}';

async function createRun(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "sdlc-policy-events-"));
  const store = await RunStore.open(join(directory, "runs.sqlite"));
  t.after(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const input: StartRecord = {
    requestKey: "policy-events",
    fingerprint: "input",
    project: directory,
    specRoot: directory,
    change: "sample",
    initialStage: "observe-intake",
    intakeJson: "{}",
    manifestJson: "{}",
  };
  const { run } = await store.start(input);
  return { store, input, run };
}

test("policy events are append-only and all run reads return committed order", async (t) => {
  const { store, input, run } = await createRun(t);
  const { run: other } = await store.start({ ...input, requestKey: "other" });

  assert.deepEqual(run.policyEvents, []);
  await assert.rejects(
    store.appendPolicyEvent(run.runId, 1, firstEvent),
    PolicyVersionConflictError,
  );
  await store.appendPolicyEvent(run.runId, 0, firstEvent);
  await assert.rejects(
    store.appendPolicyEvent(run.runId, 1, "invalid JSON"),
    /CHECK constraint failed/,
  );
  await store.appendPolicyEvent(run.runId, 1, secondEvent);
  await store.appendPolicyEvent(other.runId, 0, firstEvent);

  const updated = { ...run, policyEvents: [firstEvent, secondEvent] };
  const history = [{ ...other, policyEvents: [firstEvent] }, updated];
  assert.deepEqual(await store.findRun(run.runId), updated);
  assert.deepEqual(await store.lookupStart(input), updated);
  assert.deepEqual((await store.start(input)).run, updated);
  assert.deepEqual(await store.listRuns(input), history);
  await store.withChangeRuns(input, (runs) => {
    assert.deepEqual(runs, history);
  });

  using database = new DatabaseSync(store.databasePath, { readOnly: true });
  const versions = database
    .prepare("SELECT version FROM policy_events WHERE run_id = ? ORDER BY version")
    .all(run.runId);
  assert.deepEqual(
    versions.map((row) => row.version),
    [1, 2],
  );
});

test("independent processes can commit only one event at the same expected version", async (t) => {
  const { store, run } = await createRun(t);
  const module = new URL("../src/store/run-store.js", import.meta.url);
  const appendInProcess = (event: string) =>
    exec(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
          import { PolicyVersionConflictError, RunStore } from ${JSON.stringify(module.href)};
          const [, path, runId, event] = process.argv;
          const store = await RunStore.open(path);
          try {
            await store.appendPolicyEvent(runId, 0, event);
            console.log("committed");
          } catch (error) {
            if (!(error instanceof PolicyVersionConflictError)) throw error;
            console.log("stale");
          } finally {
            await store.close();
          }
        `,
        store.databasePath,
        run.runId,
        event,
      ],
      { timeout: subprocessTimeoutMs, windowsHide: true },
    );
  const results = await Promise.all([appendInProcess(firstEvent), appendInProcess(secondEvent)]);
  const outcomes = results.map(({ stdout }) => stdout.trim());
  assert.deepEqual(outcomes.toSorted(), ["committed", "stale"]);
  const winner = outcomes[0] === "committed" ? firstEvent : secondEvent;
  assert.deepEqual((await store.findRun(run.runId))?.policyEvents, [winner]);
});
