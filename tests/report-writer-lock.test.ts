import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { RunStore } from "../src/store/run-store.js";

test("report publication holds the SQLite writer lock until its callback finishes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sdlc-report-lock-"));
  try {
    const path = join(directory, "runs.sqlite");
    const store = await RunStore.open(path);
    try {
      using observer = new DatabaseSync(path, { timeout: 0 });
      const lock = () => observer.exec("BEGIN IMMEDIATE");
      const change = { specRoot: directory, change: "sample" };
      await assert.rejects(
        store.withChangeRuns(change, () => {
          assert.throws(
            lock,
            (error: unknown) => error instanceof Error && "errcode" in error && error.errcode === 5,
          );
          throw new Error("Simulated report failure");
        }),
        /Simulated report failure/,
      );
      lock();
      observer.exec("ROLLBACK");
    } finally {
      await store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
