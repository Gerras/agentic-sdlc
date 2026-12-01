import type { RunQueries } from "./run-connection.js";

export class PolicyVersionConflictError extends Error {
  constructor(runId: string, expectedVersion: number, actualVersion: bigint) {
    super(
      `Policy event version for run ${runId} was ${actualVersion}, expected ${expectedVersion}`,
    );
    this.name = "PolicyVersionConflictError";
  }
}

export async function appendPolicyEvent(
  db: RunQueries,
  runId: string,
  expectedVersion: number,
  eventJson: string,
): Promise<void> {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new Error("Expected a nonnegative safe integer policy version");
  }

  // RunConnection.write holds the SQLite writer lock across the version check and insert.
  const latest = await db.policyEvent.findFirst({
    where: { runId },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const actualVersion = latest?.version ?? 0n;
  if (actualVersion !== BigInt(expectedVersion)) {
    throw new PolicyVersionConflictError(runId, expectedVersion, actualVersion);
  }

  await db.policyEvent.create({ data: { runId, version: actualVersion + 1n, eventJson } });
}
