import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RunStore } from "../src/store/run-store.js";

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
