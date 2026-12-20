import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  editCount,
  event,
  recoveryProject,
  repairFollowup,
  reportOf,
} from "./fixtures/pi-recovery.js";

test("a lost workspace cannot erase a native Repair effect memo or authorize a retry", async (context) => {
  const observed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let first = true;
  const run = await recoveryProject(context, "durable-repair", async (body) => {
    if (first && repairFollowup(body)) {
      first = false;
      observed.resolve();
      await release.promise;
    }
  });
  context.after(() => release.resolve());
  const initial = run.startRun();
  const marker = await event(initial.marker);
  await event(observed.promise);
  const directory = join(run.target.state, marker.runId);
  const original = join(directory, "candidate-repair-1");
  const retired = join(directory, "retired-workspace");
  assert.equal(editCount(original), 1);
  process.kill(marker.pid, "SIGKILL");
  release.resolve();
  assert.notEqual((await initial.done).code, 0);
  renameSync(original, retired);
  assert.ok(!existsSync(original));
  const requests = run.provider.requests.length;
  const interrupted = reportOf((await run.resume(marker.runId).done).stdout);
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.repairs, 1);
  assert.equal(interrupted.repairTask, marker.repairTask);
  assert.equal(interrupted.executions.length, 1);
  const old = interrupted.executions[0];
  assert.equal(old?.generation, 1);
  assert.equal(old?.effectStarted, true);
  assert.equal(old?.restartCount, 1);
  assert.equal(old?.status, "interrupted");
  assert.match(old?.observationError ?? "", /ENOENT/u);
  assert.equal(interrupted.attempts.length, 1);
  assert.ok(interrupted.pending);
  assert.deepEqual(reportOf((await run.resume(marker.runId).done).stdout), interrupted);
  assert.equal(run.provider.requests.length, requests);
  assert.ok(!existsSync(original));
  assert.equal(editCount(retired), 1);
  const retried = await run.resume(marker.runId, interrupted.pending.token).done;
  assert.equal(retried.code, 0, retried.stderr);
  const report = reportOf(retried.stdout);
  assert.equal(report.repairs, 1);
  assert.equal(report.repairTask, marker.repairTask);
  assert.equal(report.executions.length, 2);
  assert.equal(report.executions[1]?.generation, 2);
  assert.equal(report.decisions.length, 1);
  const b = report.attempts[1];
  assert.ok(b);
  assert.equal(editCount(b.root), 1);
  assert.equal(editCount(retired), 1);
  assert.equal(run.provider.requests.filter(repairFollowup).length, 2);
  assert.equal(run.provider.requests.length, requests + 4);

  // Copying a completed store must never redirect output into the original run directory.
  const duplicateId = randomUUID();
  const duplicateDir = join(run.target.state, duplicateId);
  mkdirSync(duplicateDir);
  copyFileSync(join(directory, "workflow.sqlite"), join(duplicateDir, "workflow.sqlite"));
  const reportBytes = readFileSync(report.reportPath);
  const wrongIdentity = await run.resume(duplicateId).done;
  assert.notEqual(wrongIdentity.code, 0);
  assert.match(wrongIdentity.stderr, /Stored Pi run identity does not match/u);
  assert.equal(wrongIdentity.stdout.trim(), "");
  assert.ok(!existsSync(join(duplicateDir, "report.json")));
  assert.deepEqual(readFileSync(report.reportPath), reportBytes);
  assert.equal(run.provider.requests.length, requests + 4);
});
