import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  editCount,
  event,
  recoveryProject,
  repairFollowup,
  reportOf,
} from "./fixtures/pi-recovery.js";

test("per-run native SQLite ownership permits B while A waits and excludes racing A resumes", async (context) => {
  const reachedRepair = Promise.withResolvers<void>();
  const releaseRepair = Promise.withResolvers<void>();
  const a = await recoveryProject(context, "durable-repair", async (body) => {
    if (repairFollowup(body)) {
      reachedRepair.resolve();
      await releaseRepair.promise;
    }
  });
  context.after(() => releaseRepair.resolve());
  const waiting = await a.startRun(true).done;
  const parked = reportOf(waiting.stdout);
  assert.equal(parked.status, "waiting");
  assert.equal(parked.pending?.kind, "approve-repair");
  assert.ok(parked.pending);
  assert.equal(a.provider.requests.length, 6);

  const forgedRun = randomUUID();
  const forgedDir = join(a.target.state, forgedRun);
  mkdirSync(forgedDir);
  copyFileSync(
    join(a.target.state, parked.runId, "workflow.sqlite"),
    join(forgedDir, "workflow.sqlite"),
  );
  const forged = await a.resume(forgedRun, parked.pending.token).done;
  assert.notEqual(forged.code, 0);
  assert.match(forged.stderr, /Stored Pi run identity does not match/u);
  assert.equal(a.provider.requests.length, 6);
  const bEntered = Promise.withResolvers<void>();
  const releaseB = Promise.withResolvers<void>();
  let bHeld = false;
  const b = await recoveryProject(context, "durable-repair", async () => {
    if (!bHeld) {
      bHeld = true;
      bEntered.resolve();
      await releaseB.promise;
    }
  });
  context.after(() => releaseB.resolve());
  const bStarted = b.startRun(true, false, a.target.state);
  await event(bEntered.promise);
  const stillPending = await a.resume(parked.runId).done;
  assert.deepEqual(reportOf(stillPending.stdout), parked);
  releaseB.resolve();
  const bResult = await bStarted.done;
  const otherWaiting = reportOf(bResult.stdout);
  assert.ok(otherWaiting.pending);
  const bAccepted = await b.resume(otherWaiting.runId, otherWaiting.pending.token, a.target.state)
    .done;
  assert.equal(bAccepted.code, 0, bAccepted.stderr);
  const other = reportOf(bAccepted.stdout);
  assert.notEqual(other.runId, parked.runId);
  assert.equal(b.provider.requests.length, 10);
  const mismatched = await a.resume(parked.runId, otherWaiting.pending.token).done;
  assert.notEqual(mismatched.code, 0);
  assert.match(mismatched.stderr, /Incompatible or stale operator decision/u);
  assert.equal(a.provider.requests.length, 6);

  const one = a.resume(parked.runId, parked.pending.token);
  const two = a.resume(parked.runId, parked.pending.token);
  await event(reachedRepair.promise);
  const rejected = await event(Promise.race([one.done, two.done]));
  assert.notEqual(rejected.code, 0, "the competing writer exited while the winner was in flight");
  assert.match(rejected.stderr, /database is locked|SQLITE_BUSY/u);
  releaseRepair.resolve();
  const results = await Promise.all([one.done, two.done]);
  const winner = results.find((result) => result.code === 0);
  assert.ok(winner, JSON.stringify(results));
  assert.equal(results.filter((result) => result.code === 0).length, 1);
  const accepted = reportOf(winner.stdout);
  assert.equal(accepted.runId, parked.runId);
  assert.equal(accepted.repairTask, parked.repairTask);
  assert.equal(accepted.workflowTask, parked.workflowTask);
  assert.deepEqual(accepted.decisions, [parked.pending]);
  assert.equal(accepted.repairs, 1);
  assert.equal(accepted.executions.length, 1);
  const repaired = accepted.attempts[1];
  assert.ok(repaired);
  assert.equal(editCount(repaired.root), 1);
  assert.equal(a.provider.requests.length, 10);
  assert.equal(a.provider.requests.filter(repairFollowup).length, 1);
  const reopened = await a.resume(parked.runId).done;
  assert.equal(reopened.code, 0, reopened.stderr);
  assert.deepEqual(reportOf(reopened.stdout), accepted);
  const duplicate = await a.resume(parked.runId, parked.pending.token).done;
  assert.notEqual(duplicate.code, 0);
  assert.match(duplicate.stderr, /Incompatible or stale operator decision/u);
  assert.equal(a.provider.requests.length, 10);
  assert.equal(b.provider.requests.length, 10);
});
