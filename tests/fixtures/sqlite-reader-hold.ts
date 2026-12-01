import assert from "node:assert/strict";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

const path = process.argv[2];
assert.ok(path && process.send, "Supply the SQLite ledger path and test IPC channel");

using reader = new DatabaseSync(path, { readOnly: true });
assert.deepEqual({ ...reader.prepare("PRAGMA journal_mode").get() }, { journal_mode: "delete" });
reader.exec("BEGIN");
reader.prepare("SELECT ledger_id FROM run_store").get();
const disconnected = once(process, "disconnect");
process.send("holding-read-transaction");
await disconnected;
reader.exec("ROLLBACK");
