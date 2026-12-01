import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  type ChangeIdentity,
  type IntentCompletion,
  type RunLease,
  type RunOwner,
  type RunRecord,
  readRun,
  type StartIdentity,
  type StartRecord,
} from "./run-record.js";
import { initializeRunSchema, transaction } from "./run-schema.js";

export type {
  ChangeIdentity,
  RunLease,
  RunRecord,
  StartIdentity,
  StartRecord,
} from "./run-record.js";

export class RequestConflictError extends Error {
  constructor() {
    super("Start request key is already bound to different inputs");
    this.name = "RequestConflictError";
  }
}

type StartOutcome = { kind: "created" | "replayed"; run: RunRecord };
type AcquireOutcome = { kind: "acquired" | "busy"; lease: RunLease } | { kind: "finished" };

const selectRun = "SELECT runs.*, initial_intents.* FROM runs JOIN initial_intents USING (run_id)";
const leaseWhere = "run_id = ? AND owner_id = ? AND owner_pid = ? AND generation = ?";
const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function sameLease(current: RunLease, expected: RunLease | undefined): boolean {
  return (
    current.runId === expected?.runId &&
    current.ownerId === expected.ownerId &&
    current.ownerPid === expected.ownerPid &&
    current.generation === expected.generation
  );
}

export class RunStore {
  readonly ledgerId: string;
  private readonly database: DatabaseSync;

  constructor(databasePath: string) {
    this.database = new DatabaseSync(databasePath, { timeout: 10_000 });
    try {
      this.database.exec("PRAGMA synchronous = FULL");
      this.ledgerId = initializeRunSchema(this.database);
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  close(): void {
    this.database.close();
  }

  lookupStart({ requestKey, fingerprint }: StartIdentity): RunRecord | undefined {
    const row = this.database.prepare(`${selectRun} WHERE request_key = ?`).get(requestKey);
    if (row && row.fingerprint !== fingerprint) {
      throw new RequestConflictError();
    }
    return row && readRun(row);
  }

  start(input: StartRecord, generateUuid: () => string = randomUUID): StartOutcome {
    return transaction(this.database, () => {
      const existing = this.lookupStart(input);
      if (existing) {
        return { kind: "replayed", run: existing };
      }

      const runId = this.allocateRunId(generateUuid);
      this.database
        .prepare(`
        INSERT INTO runs (run_id, request_key, fingerprint, project, spec_root, change_id,
          intake_json, manifest_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
        .run(
          runId,
          input.requestKey,
          input.fingerprint,
          input.project,
          input.specRoot,
          input.change,
          input.intakeJson,
          input.manifestJson,
        );
      this.database
        .prepare(`
        INSERT INTO initial_intents (run_id, invocation_id, stage) VALUES (?, ?, ?)
      `)
        .run(runId, `${runId}:initial`, input.initialStage);
      return { kind: "created", run: this.requireRun(runId) };
    });
  }

  private allocateRunId(generateUuid: () => string): string {
    const collision = this.database.prepare("SELECT 1 FROM runs WHERE run_id = ?");
    for (let attempt = 0; attempt < 16; attempt++) {
      const runId = generateUuid();
      if (!uuidV4.test(runId)) {
        throw new Error("Run ID generator must return a lowercase UUIDv4");
      }
      if (!collision.get(runId)) {
        return runId;
      }
    }
    throw new Error("Unable to allocate a unique run UUID");
  }

  findRun(runId: string): RunRecord | undefined {
    const row = this.database.prepare(`${selectRun} WHERE run_id = ?`).get(runId);
    return row && readRun(row);
  }

  private requireRun(runId: string): RunRecord {
    const run = this.findRun(runId);
    if (!run) {
      throw new Error(`Unknown run ${runId}`);
    }
    return run;
  }

  listRuns({ specRoot, change }: ChangeIdentity): RunRecord[] {
    return this.database
      .prepare(`
      ${selectRun} WHERE spec_root = ? AND change_id = ? ORDER BY start_sequence DESC
    `)
      .all(specRoot, change)
      .map(readRun);
  }

  withChangeRuns(change: ChangeIdentity, publish: (runs: readonly RunRecord[]) => undefined): void {
    transaction(this.database, () => {
      publish(this.listRuns(change));
    });
  }

  // A caller must reconcile the old owner before presenting its observed lease for replacement.
  acquire(runId: string, owner: RunOwner, replace?: RunLease): AcquireOutcome {
    return transaction(this.database, () => {
      const run = this.requireRun(runId);
      if (run.intent.status !== "pending") {
        return { kind: "finished" };
      }
      if (run.lease && !sameLease(run.lease, replace)) {
        return { kind: "busy", lease: run.lease };
      }
      const row = this.database
        .prepare(`
        UPDATE runs SET owner_id = ?, owner_pid = ?, generation = generation + 1
        WHERE run_id = ? RETURNING generation
      `)
        .get(owner.ownerId, owner.ownerPid, runId);
      const generation = row?.generation;
      if (typeof generation !== "number" || !Number.isSafeInteger(generation)) {
        throw new Error(`Failed to allocate a writer generation for run ${runId}`);
      }
      return { kind: "acquired", lease: { ...owner, runId, generation } };
    });
  }

  release(lease: RunLease): boolean {
    return (
      this.database
        .prepare(`
      UPDATE runs SET owner_id = NULL, owner_pid = NULL WHERE ${leaseWhere}
    `)
        .run(lease.runId, lease.ownerId, lease.ownerPid, lease.generation).changes === 1
    );
  }

  complete(lease: RunLease, completion: IntentCompletion): boolean {
    return transaction(this.database, () => {
      if (!this.release(lease)) {
        return false;
      }
      const result = this.database
        .prepare(`
        UPDATE initial_intents SET status = ?, result_json = ?
        WHERE run_id = ? AND status = 'pending'
      `)
        .run(completion.status, completion.resultJson, lease.runId);
      if (result.changes !== 1) {
        throw new Error(`No pending dispatch intent for writer of run ${lease.runId}`);
      }
      return true;
    });
  }
}
