import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RunStore, type StartRecord } from "../src/store/run-store.js";

const probe = fileURLToPath(new URL("./fixtures/sqlite-writer-probe.js", import.meta.url));
const sqliteBusy = 5;

function assertWriterProbe(path: string, expected: number) {
  // POSIX file locks are process-owned. Probe with the same boundary as another CLI invocation.
  const child = spawnSync(process.execPath, [probe, path], {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null, child.stderr);
  assert.equal(child.status, expected, child.stderr || "Unexpected SQLite writer probe status");
}

test("report publication holds the SQLite writer lock until its callback finishes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sdlc-report-lock-"));
  try {
    const path = join(directory, "runs.sqlite");
    const store = await RunStore.open(path);
    try {
      const change = { specRoot: directory, change: "sample" };
      await assert.rejects(
        store.withChangeRuns(change, () => {
          assertWriterProbe(path, sqliteBusy);
          throw new Error("Simulated report failure");
        }),
        /Simulated report failure/,
      );
      assertWriterProbe(path, 0);
    } finally {
      await store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a busy commit releases the writer lock and the same store can retry", {
  timeout: 40_000,
}, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sdlc-busy-commit-"));
  const path = join(directory, "runs.sqlite");
  const stores: RunStore[] = [];
  t.after(async () => {
    for (const store of stores) {
      await store.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });
  const original = await RunStore.open(path);
  stores.push(original);
  const peer = await RunStore.open(path);
  stores.push(peer);
  const reader = fork(new URL("./fixtures/sqlite-reader-hold.js", import.meta.url), [path], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const exited = once(reader, "exit");
  const input: StartRecord = {
    project: directory,
    specRoot: directory,
    change: "sample",
    requestKey: "interrupted-commit",
    fingerprint: "inputs",
    initialStage: "observe-intake",
    intakeJson: "{}",
    manifestJson: "{}",
  };
  try {
    const [ready] = await Promise.race([once(reader, "message"), exited]);
    assert.equal(ready, "holding-read-transaction");
    let entered = false;
    const start = original.start(input, () => {
      entered = true;
      return "00000000-0000-4000-8000-000000000001";
    });
    const [, found] = await Promise.all([
      assert.rejects(start, /SocketTimeout/),
      peer.lookupStart(input),
    ]);
    assert.equal(entered, true, "The reader blocked commit after SQLite admitted the writer");
    assert.equal(found, undefined);
    // BEGIN IMMEDIATE is compatible with a reader, but conflicts with a stranded writer.
    assertWriterProbe(path, 0);
  } finally {
    if (reader.connected) {
      reader.disconnect();
    }
    assert.deepEqual(await exited, [0, null]);
  }

  const [retry, competing] = await Promise.all([original.start(input), peer.start(input)]);
  assert.equal(retry.kind, "created");
  assert.equal(retry.run.startSequence, 1);
  assert.equal(retry.run.intent.status, "pending");
  assert.deepEqual(competing, { kind: "replayed", run: retry.run });
  assert.deepEqual(await peer.listRuns(input), [retry.run]);
});
