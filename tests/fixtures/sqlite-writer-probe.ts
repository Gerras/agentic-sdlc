import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const path = process.argv[2];
assert.ok(path, "Supply the SQLite ledger path");

using observer = new DatabaseSync(path, { timeout: 0 });
try {
  observer.exec("BEGIN IMMEDIATE");
} catch (error) {
  // Node's native SQLite driver exposes the SQLite result code as errcode.
  if (!(error instanceof Error && "errcode" in error && error.errcode === 5)) {
    throw error;
  }
  process.exitCode = error.errcode;
}
if (observer.isTransaction) {
  observer.exec("ROLLBACK");
}
