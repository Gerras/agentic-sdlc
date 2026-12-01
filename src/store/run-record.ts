import type { SQLOutputValue } from "node:sqlite";

export interface ChangeIdentity {
  readonly specRoot: string;
  readonly change: string;
}

export interface StartIdentity {
  readonly requestKey: string;
  readonly fingerprint: string;
}

export interface StartRecord extends ChangeIdentity, StartIdentity {
  readonly project: string;
  readonly intakeJson: string;
  readonly manifestJson: string;
  readonly initialStage: string;
}

export interface RunOwner {
  readonly ownerId: string;
  readonly ownerPid: number;
}

export interface RunLease extends RunOwner {
  readonly runId: string;
  readonly generation: number;
}

export interface IntentCompletion {
  readonly status: "succeeded" | "invalid_output" | "failed";
  readonly resultJson: string;
}

export type RunIntent = {
  readonly invocationId: string;
  readonly stage: string;
} & (IntentCompletion | { readonly status: "pending"; readonly resultJson: null });

export interface RunRecord extends ChangeIdentity {
  readonly runId: string;
  readonly startSequence: number;
  readonly project: string;
  readonly intakeJson: string;
  readonly manifestJson: string;
  readonly intent: RunIntent;
  readonly lease: RunLease | null;
}

type Row = Record<string, SQLOutputValue>;

function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new Error(`Expected text in run store column ${column}`);
  }
  return value;
}

function integer(row: Row, column: string): number {
  const value = row[column];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`Expected a safe integer in run store column ${column}`);
  }
  return value;
}

function readIntent(row: Row): RunIntent {
  const invocationId = text(row, "invocation_id");
  const stage = text(row, "stage");
  const status = row.status;
  switch (status) {
    case "pending":
      return { invocationId, stage, status, resultJson: null };
    case "succeeded":
    case "invalid_output":
    case "failed":
      return { invocationId, stage, status, resultJson: text(row, "result_json") };
    default:
      throw new Error("Unknown stored dispatch intent status");
  }
}

export function readRun(row: Row): RunRecord {
  const runId = text(row, "run_id");
  return {
    runId,
    startSequence: integer(row, "start_sequence"),
    project: text(row, "project"),
    specRoot: text(row, "spec_root"),
    change: text(row, "change_id"),
    intakeJson: text(row, "intake_json"),
    manifestJson: text(row, "manifest_json"),
    intent: readIntent(row),
    lease:
      row.owner_id === null
        ? null
        : {
            runId,
            ownerId: text(row, "owner_id"),
            ownerPid: integer(row, "owner_pid"),
            generation: integer(row, "generation"),
          },
  };
}
