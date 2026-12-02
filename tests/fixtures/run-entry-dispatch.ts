import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import {
  readStageMessage,
  StageMessageKind,
  stageMessageVersion,
} from "../../src/controller/workflow/messages.js";
import {
  AcquireOutcomeKind,
  type EntryDispatch,
  IntentStatus,
  type RunLease,
  RunStore,
  type StartRecord,
} from "../../src/store/run-store.js";

export const entryStart: StartRecord = {
  requestKey: "entry-dispatch",
  fingerprint: "same-input",
  project: "/project",
  specRoot: "/project/openspec",
  change: "fix-export",
  initialStage: "observe-intake",
  intakeJson: '{"status":"planning_required"}',
  manifestJson: '{"workflow":"sealed"}',
};
export const successfulIntake = {
  status: IntentStatus.succeeded,
  resultJson: '{"observation":{"status":"planning_required"}}',
};

export function entryDispatch(runId: string, attemptId = "planner-1"): EntryDispatch {
  return {
    entryId: "plan",
    invocation: {
      version: stageMessageVersion,
      message: StageMessageKind.Invoke,
      runId,
      nodeId: "plan",
      attemptId,
      inputs: { requirements: { type: "requirements@1", digest: `sha256:${"a".repeat(64)}` } },
    },
  };
}

export function assertEntry(actual: EntryDispatch | undefined, expected: EntryDispatch): void {
  assert.deepEqual(actual, {
    entryId: expected.entryId,
    invocation: readStageMessage(expected.invocation),
  });
}

export function entryLedger(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "sdlc-entry-ledger-"));
  const path = join(directory, "runs.sqlite");
  const stores: RunStore[] = [];
  t.after(async () => {
    for (const store of stores) {
      await store.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    path,
    async open() {
      const store = await RunStore.open(path);
      stores.push(store);
      return store;
    },
  };
}

export async function acquireEntryLease(
  store: RunStore,
  runId: string,
  ownerId: string,
  replace?: RunLease,
): Promise<RunLease> {
  const acquired = await store.acquire(runId, { ownerId, ownerPid: process.pid }, replace);
  assert.equal(acquired.kind, AcquireOutcomeKind.Acquired);
  return acquired.lease;
}
