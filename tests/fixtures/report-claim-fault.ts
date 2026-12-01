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
