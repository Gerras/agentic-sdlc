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
