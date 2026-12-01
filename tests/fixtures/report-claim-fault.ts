import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import BetterSqlite3 from "better-sqlite3";

const prepare = BetterSqlite3.prototype.prepare<unknown[]>;
const wroteIntent = new WeakSet<BetterSqlite3.Database>();
const mode = process.env.TEST_REPORT_CLAIM;

function stop(): never {
  process.send?.("start-interrupted");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
  throw new Error("The start fixture was still alive after its test window");
}

// The adapter executes transaction control and typed queries via prepared statements.
Object.defineProperty(BetterSqlite3.prototype, "prepare", {
  value(this: BetterSqlite3.Database, sql: string) {
    if (
      /^INSERT INTO (?:["\x60]main["\x60]\.)?["\x60]?initial_intents["\x60]?(?=[\s(])/u.test(sql)
    ) {
      if (mode === "fail") {
        throw new Error("Injected initial intent failure");
      }
      if (mode === "stop-before-commit") {
        stop();
      }
      wroteIntent.add(this);
    }
    const statement = prepare.call(this, sql);
    if (sql === "COMMIT" && wroteIntent.has(this) && mode === "stop-after-commit") {
      const run = statement.run.bind(statement);
      statement.run = () => {
        run();
        return stop();
      };
    }
    return statement;
  },
});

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
