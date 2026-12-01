import type { InitialIntent, Prisma } from "../generated/prisma/client.js";
import { IntentStatus } from "../generated/prisma/enums.js";

const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

export function isRunId(value: string): boolean {
  return uuidV4.test(value);
}

export interface ChangeIdentity {
  readonly specRoot: string;
  readonly change: string;
}

export interface StartIdentity {
  readonly requestKey: string;
  readonly fingerprint: string;
}

export class RequestConflictError extends Error {
  constructor() {
    super("Start request key is already bound to different inputs");
    this.name = "RequestConflictError";
  }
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

export function sameLease(current: RunLease, expected: RunLease | undefined): boolean {
  return (
    current.runId === expected?.runId &&
    current.ownerId === expected.ownerId &&
    current.ownerPid === expected.ownerPid &&
    current.generation === expected.generation
  );
}

export interface IntentCompletion {
  readonly status: Exclude<IntentStatus, typeof IntentStatus.pending>;
  readonly resultJson: string;
}

export type RunIntent = {
  readonly invocationId: string;
  readonly stage: string;
} & (
  | IntentCompletion
  | { readonly status: typeof IntentStatus.pending; readonly resultJson: null }
);

export interface RunRecord extends ChangeIdentity {
  readonly runId: string;
  readonly startSequence: number;
  readonly project: string;
  readonly intakeJson: string;
  readonly manifestJson: string;
  readonly intent: RunIntent;
  readonly lease: RunLease | null;
  readonly policyEvents: readonly string[];
}

export const StartOutcomeKind = {
  Created: "created",
  Replayed: "replayed",
} as const;

export type StartOutcome = {
  kind: (typeof StartOutcomeKind)[keyof typeof StartOutcomeKind];
  run: RunRecord;
};

export const AcquireOutcomeKind = {
  Acquired: "acquired",
  Busy: "busy",
  Finished: "finished",
} as const;

export type AcquireOutcome =
  | { kind: typeof AcquireOutcomeKind.Acquired; lease: RunLease }
  | { kind: typeof AcquireOutcomeKind.Busy; lease: RunLease }
  | { kind: typeof AcquireOutcomeKind.Finished };

export const includeRunDetails = {
  intent: true,
  policyEvents: { orderBy: { version: "asc" }, select: { eventJson: true } },
} as const satisfies Prisma.RunInclude;

type RunRow = Prisma.RunGetPayload<{ include: typeof includeRunDetails }>;

export function readRunInteger(value: bigint | null, column: string): number {
  const integer = Number(value);
  if (value === null || !Number.isSafeInteger(integer)) {
    throw new Error(`Expected a safe integer in run store column ${column}`);
  }
  return integer;
}

function readIntent({ invocationId, stage, status, resultJson }: InitialIntent): RunIntent {
  switch (status) {
    case IntentStatus.pending:
      return { invocationId, stage, status, resultJson: null };
    case IntentStatus.succeeded:
    case IntentStatus.invalid_output:
    case IntentStatus.failed:
      if (resultJson === null) {
        throw new Error("Expected a result for a completed dispatch intent");
      }
      return { invocationId, stage, status, resultJson };
    default:
      throw new Error(`Unknown stored dispatch intent status: ${status satisfies never}`);
  }
}

export function readRun(row: RunRow): RunRecord {
  const { runId, project, specRoot, changeId, intakeJson, manifestJson, intent, ownerId } = row;
  if (intent === null) {
    throw new Error(`No initial dispatch intent for run ${runId}`);
  }

  return {
    runId,
    startSequence: readRunInteger(row.startSequence, "start_sequence"),
    project,
    specRoot,
    change: changeId,
    intakeJson,
    manifestJson,
    intent: readIntent(intent),
    policyEvents: row.policyEvents.map(({ eventJson }) => eventJson),
    lease:
      ownerId === null
        ? null
        : {
            runId,
            ownerId,
            ownerPid: readRunInteger(row.ownerPid, "owner_pid"),
            generation: readRunInteger(row.generation, "generation"),
          },
  };
}
