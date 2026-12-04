import BetterSqlite3 from "better-sqlite3";

const prepare = BetterSqlite3.prototype.prepare<unknown[]>;
const writingStage = new WeakSet<BetterSqlite3.Database>();
const stageInsert =
  /^INSERT INTO (?:["\x60]main["\x60]\.)?["\x60]?workflow_stage_results["\x60]?(?=[\s(])/u;
const lostStageReply = 73;

Object.defineProperty(BetterSqlite3.prototype, "prepare", {
  /** Interrupts a CLI resume immediately after SQLite commits its stage result. */
  value(this: BetterSqlite3.Database, sql: string) {
    const statement = prepare.call(this, sql);
    if (stageInsert.test(sql)) {
      writingStage.add(this);
    }
    if (sql === "COMMIT" && writingStage.has(this)) {
      const run = statement.run.bind(statement);
      statement.run = () => {
        run();
        process.exit(lostStageReply);
      };
    }
    return statement;
  },
});
