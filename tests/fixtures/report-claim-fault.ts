import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";

const prepare = DatabaseSync.prototype.prepare;
const exec = DatabaseSync.prototype.exec;
let wroteIntent = false;

function stop() {
  process.send?.("start-interrupted");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
  throw new Error("The start fixture was still alive after its test window");
}

DatabaseSync.prototype.prepare = function (sql) {
  if (sql.includes("INSERT INTO initial_intents")) {
    const mode = process.env.TEST_REPORT_CLAIM;
    if (mode === "fail") {
      throw new Error("Injected initial intent failure");
    }
    if (mode === "stop-before-commit") {
      stop();
    }
    wroteIntent = true;
  }
  return prepare.call(this, sql);
};

DatabaseSync.prototype.exec = function (sql) {
  exec.call(this, sql);
  if (sql === "COMMIT" && wroteIntent && process.env.TEST_REPORT_CLAIM === "stop-after-commit") {
    stop();
  }
};

const renameMode = process.env.TEST_REPORT_CLAIM;
if (
  process.platform === "win32" &&
  (renameMode === "retry-promotion" || renameMode === "foreign-during-promotion")
) {
  const rename = fs.renameSync;
  let failuresRemaining = 2;
  fs.renameSync = (source, destination) => {
    if (
      typeof destination === "string" &&
      basename(destination) === ".ledger" &&
      failuresRemaining > 0
    ) {
      const current = fs.readFileSync(destination, "utf8");
      assert.match(current, /^\{"version":1,/);
      failuresRemaining--;
      if (renameMode === "foreign-during-promotion") {
        fs.writeFileSync(destination, "3e289c58-73c9-4fe3-a59e-59d95d7855aa\n");
      }
      process.stderr.write("Injected Windows report claim sharing failure\n");
      throw Object.assign(new Error("Injected report claim sharing failure"), { code: "EPERM" });
    }
    rename(source, destination);
  };
  syncBuiltinESMExports();
}
