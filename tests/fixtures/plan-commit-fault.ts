import BetterSqlite3 from "better-sqlite3";

const prepare = BetterSqlite3.prototype.prepare<unknown[]>;
const writingPlan = new WeakSet<BetterSqlite3.Database>();
const planInsert =
  /^INSERT INTO (?:["\x60]main["\x60]\.)?["\x60]?workflow_plan_results["\x60]?(?=[\s(])/u;
const lostPlanReply = 73;

// Interrupt the real resume immediately after SQLite commits the Plan transaction.
Object.defineProperty(BetterSqlite3.prototype, "prepare", {
  value(this: BetterSqlite3.Database, sql: string) {
    const statement = prepare.call(this, sql);
    if (planInsert.test(sql)) {
      writingPlan.add(this);
    }
    if (sql === "COMMIT" && writingPlan.has(this)) {
      const run = statement.run.bind(statement);
      statement.run = () => {
        run();
        process.exit(lostPlanReply);
      };
    }
    return statement;
  },
});
