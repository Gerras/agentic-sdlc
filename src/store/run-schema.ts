import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Database } from "better-sqlite3";

const initialSchema = new URL("./migrations/001-run-store.sql", import.meta.url);

function schemaVersion(database: Database): unknown {
  return database.pragma("user_version", { simple: true });
}

function existingLedger(database: Database, version: unknown): string {
  if (version !== 1) {
    throw new Error(`Unsupported run store schema version ${String(version)}`);
  }

  const id = database
    .prepare<[], { ledger_id: unknown }>("SELECT ledger_id FROM run_store WHERE singleton = 1")
    .get()?.ledger_id;
  if (typeof id !== "string") {
    throw new Error("Run store has no ledger ID");
  }
  return id;
}

export function initializeRunSchema(database: Database): string {
  const version = schemaVersion(database);
  if (version !== 0) {
    return existingLedger(database, version);
  }

  const initialize = database.transaction(() => {
    // Another process can finish initializing between the first read and our writer lock.
    const lockedVersion = schemaVersion(database);
    if (lockedVersion !== 0) {
      return existingLedger(database, lockedVersion);
    }

    database.exec(readFileSync(initialSchema, "utf8"));
    const id = randomUUID();
    database.prepare("INSERT INTO run_store (singleton, ledger_id) VALUES (1, ?)").run(id);
    return id;
  });
  return initialize.immediate();
}
