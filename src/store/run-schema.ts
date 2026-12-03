import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Database } from "better-sqlite3";

const initialSchema = new URL("./migrations/001-run-store.sql", import.meta.url);
const policyEventMigration = new URL("./migrations/002-policy-events.sql", import.meta.url);
const workflowDispatchMigration = new URL(
  "./migrations/003-workflow-dispatch-intents.sql",
  import.meta.url,
);
const planResultMigration = new URL("./migrations/004-workflow-plan-results.sql", import.meta.url);
const initialSchemaVersion = 1;
const policyEventSchemaVersion = 2;
const workflowDispatchSchemaVersion = 3;
const currentSchemaVersion = 4;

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
    switch (lockedVersion) {
      case 0: {
        if (expectedLedgerId !== undefined) {
          throw new Error("Run store ledger changed before opening");
        }
        database.exec(readFileSync(initialSchema, "utf8"));
        const id = randomUUID();
        database.prepare("INSERT INTO run_store (singleton, ledger_id) VALUES (1, ?)").run(id);
        database.exec(readFileSync(policyEventMigration, "utf8"));
        database.exec(readFileSync(workflowDispatchMigration, "utf8"));
        database.exec(readFileSync(planResultMigration, "utf8"));
        return id;
      }
      case initialSchemaVersion: {
        const id = existingLedger(database, expectedLedgerId);
        database.exec(readFileSync(policyEventMigration, "utf8"));
        database.exec(readFileSync(workflowDispatchMigration, "utf8"));
        database.exec(readFileSync(planResultMigration, "utf8"));
        return id;
      }
      case policyEventSchemaVersion: {
        const id = existingLedger(database, expectedLedgerId);
        database.exec(readFileSync(workflowDispatchMigration, "utf8"));
        database.exec(readFileSync(planResultMigration, "utf8"));
        return id;
      }
      case workflowDispatchSchemaVersion: {
        const id = existingLedger(database, expectedLedgerId);
        database.exec(readFileSync(planResultMigration, "utf8"));
        return id;
      }
      case currentSchemaVersion:
        return existingLedger(database, expectedLedgerId);
      default:
        throw new Error(`Unsupported run store schema version ${String(lockedVersion)}`);
    }
  });
  return initialize.immediate();
}
