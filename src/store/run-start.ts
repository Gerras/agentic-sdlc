import type { RunQueries } from "./run-connection.js";
import {
  includeRunDetails,
  isRunId,
  RequestConflictError,
  readRun,
  type StartIdentity,
  type StartOutcome,
  StartOutcomeKind,
  type StartRecord,
} from "./run-record.js";

const initialInvocationSuffix = "initial";
const maxRunIdAllocationAttempts = 16;

export async function lookupStart(db: RunQueries, { requestKey, fingerprint }: StartIdentity) {
  const row = await db.run.findUnique({ where: { requestKey }, include: includeRunDetails });
  if (row && row.fingerprint !== fingerprint) {
    throw new RequestConflictError();
  }
  return row ? readRun(row) : undefined;
}

async function allocateRunId(db: RunQueries, generateUuid: () => string) {
  for (let attempt = 0; attempt < maxRunIdAllocationAttempts; attempt++) {
    const runId = generateUuid();
    if (!isRunId(runId)) {
      throw new Error("Run ID generator must return a lowercase UUIDv4");
    }
    const collision = await db.run.findUnique({ where: { runId }, select: { runId: true } });
    if (!collision) {
      return runId;
    }
  }
  throw new Error("Unable to allocate a unique run UUID");
}

export async function startRun(
  db: RunQueries,
  input: StartRecord,
  generateUuid: () => string,
): Promise<StartOutcome> {
  const existing = await lookupStart(db, input);
  if (existing) {
    return { kind: StartOutcomeKind.Replayed, run: existing };
  }

  const runId = await allocateRunId(db, generateUuid);
  const row = await db.run.create({
    data: {
      runId,
      requestKey: input.requestKey,
      fingerprint: input.fingerprint,
      project: input.project,
      specRoot: input.specRoot,
      changeId: input.change,
      intakeJson: input.intakeJson,
      manifestJson: input.manifestJson,
    },
  });
  const intent = await db.initialIntent.create({
    data: {
      runId,
      invocationId: `${runId}:${initialInvocationSuffix}`,
      stage: input.initialStage,
    },
  });
  return { kind: StartOutcomeKind.Created, run: readRun({ ...row, intent, policyEvents: [] }) };
}
