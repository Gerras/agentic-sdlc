import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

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

export function initializeRunSchema(database: DatabaseSync): string {
  return transaction(database, () => {
    const version = database.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 1) {
      const id = database
        .prepare("SELECT ledger_id FROM run_store WHERE singleton = 1")
        .get()?.ledger_id;
      if (typeof id !== "string") {
        throw new Error("Run store has no ledger ID");
      }
      return id;
    }
    if (version !== 0) {
      throw new Error(`Unsupported run store schema version ${String(version)}`);
    }
    database.exec(`
      CREATE TABLE run_store (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        ledger_id TEXT NOT NULL
      ) STRICT;

      CREATE TABLE runs (
        start_sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL UNIQUE,
        request_key TEXT NOT NULL UNIQUE CHECK (length(request_key) > 0),
        fingerprint TEXT NOT NULL CHECK (length(fingerprint) > 0),
        project TEXT NOT NULL,
        spec_root TEXT NOT NULL,
        change_id TEXT NOT NULL,
        intake_json TEXT NOT NULL CHECK (json_valid(intake_json)),
        manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
        generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
        owner_id TEXT CHECK (length(owner_id) > 0),
        owner_pid INTEGER CHECK (owner_pid > 0),
        CHECK ((owner_id IS NULL) = (owner_pid IS NULL))
      ) STRICT;

      CREATE INDEX runs_by_change ON runs (spec_root, change_id, start_sequence DESC);

      CREATE TABLE initial_intents (
        run_id TEXT PRIMARY KEY REFERENCES runs (run_id),
        invocation_id TEXT NOT NULL UNIQUE,
        stage TEXT NOT NULL CHECK (length(stage) > 0),
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'succeeded', 'invalid_output', 'failed')),
        result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
        CHECK ((status = 'pending') = (result_json IS NULL))
      ) STRICT;

      PRAGMA user_version = 1;
    `);
    const id = randomUUID();
    database.prepare("INSERT INTO run_store (singleton, ledger_id) VALUES (1, ?)").run(id);
    return id;
  });
}
