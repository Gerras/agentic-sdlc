import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Database } from "better-sqlite3";

const initialSchema = new URL("./migrations/001-run-store.sql", import.meta.url);
const initialSchemaVersion = 1;
// Ordered by the schema version each migration produces. SQLite records that version in the SQL.
const upgrades = [
  new URL("./migrations/002-policy-events.sql", import.meta.url),
  new URL("./migrations/003-workflow-dispatch-intents.sql", import.meta.url),
  new URL("./migrations/004-workflow-plan-results.sql", import.meta.url),
  new URL("./migrations/005-workflow-plan-failures.sql", import.meta.url),
  new URL("./migrations/006-workflow-stage-results.sql", import.meta.url),
];
const currentSchemaVersion = initialSchemaVersion + upgrades.length;

function schemaVersion(database: Database): unknown {
  return database.pragma("user_version", { simple: true });
}

function existingLedger(database: Database, expectedLedgerId?: string): string {
  const id = database
    .prepare<[], { ledger_id: unknown }>("SELECT ledger_id FROM run_store WHERE singleton = 1")
    .get()?.ledger_id;
  if (typeof id !== "string") {
    throw new Error("Run store has no ledger ID");
  }
  if (expectedLedgerId !== undefined && id !== expectedLedgerId) {
    throw new Error("Run store ledger changed before opening");
  }
  return id;
}

export function initializeRunSchema(database: Database, expectedLedgerId?: string): string {
  if (schemaVersion(database) === currentSchemaVersion) {
    return existingLedger(database, expectedLedgerId);
  }

  const initialize = database.transaction(() => {
    // Another process can finish initializing or upgrading before we acquire the writer lock.
    const lockedVersion = schemaVersion(database);
    if (
      typeof lockedVersion !== "number" ||
      !Number.isInteger(lockedVersion) ||
      lockedVersion < 0 ||
      lockedVersion > currentSchemaVersion
    ) {
      throw new Error(`Unsupported run store schema version ${String(lockedVersion)}`);
    }
    let id: string;
    if (lockedVersion === 0) {
      if (expectedLedgerId !== undefined) {
        throw new Error("Run store ledger changed before opening");
      }
      database.exec(readFileSync(initialSchema, "utf8"));
      id = randomUUID();
      database.prepare("INSERT INTO run_store (singleton, ledger_id) VALUES (1, ?)").run(id);
    } else {
      id = existingLedger(database, expectedLedgerId);
    }
    for (const migration of upgrades.slice(
      Math.max(lockedVersion, initialSchemaVersion) - initialSchemaVersion,
    )) {
      database.exec(readFileSync(migration, "utf8"));
    }
    return id;
  });
  return initialize.immediate();
}
