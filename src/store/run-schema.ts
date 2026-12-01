import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

const initialSchema = new URL("./migrations/001-run-store.sql", import.meta.url);

export function transaction<T>(database: DatabaseSync, operation: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    if (database.isTransaction) {
      database.exec("ROLLBACK");
    }
    throw error;
  }
}

function schemaVersion(database: DatabaseSync): SQLOutputValue | undefined {
  return database.prepare("PRAGMA user_version").get()?.user_version;
}

function existingLedger(database: DatabaseSync, version: SQLOutputValue | undefined): string {
  if (version !== 1) {
    throw new Error(`Unsupported run store schema version ${String(version)}`);
  }

  const id = database
    .prepare("SELECT ledger_id FROM run_store WHERE singleton = 1")
    .get()?.ledger_id;
  if (typeof id !== "string") {
    throw new Error("Run store has no ledger ID");
  }
  return id;
}

export function initializeRunSchema(database: DatabaseSync): string {
  const version = schemaVersion(database);
  if (version !== 0) {
    return existingLedger(database, version);
  }

  return transaction(database, () => {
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
}
