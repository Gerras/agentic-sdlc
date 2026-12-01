import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { RunLease } from "../../store/run-store.js";
import { hasCode } from "../intake/paths.js";

const writerLockBusyTimeoutMs = 0;
// An owner with this prefix keeps its per-run lock open through dispatch and completion.
const lockOwnerPrefix = "sqlite-writer:";

export function localRunOwner() {
  return { ownerId: `${lockOwnerPrefix}${randomUUID()}`, ownerPid: process.pid };
}

export function lockRunWriter(databasePath: string, runId: string): DatabaseSync | undefined {
  const digest = createHash("sha256").update(runId).digest("hex");
  const lock = new DatabaseSync(`${databasePath}.${digest}.writer-lock`, {
    timeout: writerLockBusyTimeoutMs,
  });
  try {
    lock.exec("BEGIN IMMEDIATE");
    return lock;
  } catch (error) {
    lock.close();
    if (!(error instanceof Error && "errcode" in error && error.errcode === 5)) {
      throw error;
    }
    return undefined;
  }
}

// Call only after acquiring the per-run lock and reloading the current lease.
export function abandonedRunOwner(lease: RunLease | null): RunLease | undefined {
  if (!lease) {
    return undefined;
  }
  if (lease.ownerId.startsWith(lockOwnerPrefix)) {
    return lease;
  }
  try {
    process.kill(lease.ownerPid, 0);
    return undefined;
  } catch (error) {
    // A legacy owner has no lock. Take over only when its PID is gone.
    return hasCode(error, "ESRCH") ? lease : undefined;
  }
}
