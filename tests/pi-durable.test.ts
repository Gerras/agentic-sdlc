import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { digest } from "../v2/candidate.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { chargeRepair } from "../v2/traversals.js";
import { commitRepair, readRun, readTransactionalRun, writeRun } from "../v2/workflow-state.js";
import { reproducePatch } from "./fixtures/pi-evidence.js";
import {
  editCount,
  event,
  recoveryProject,
  repairFollowup,
  reportOf,
  retiredWrite,
} from "./fixtures/pi-recovery.js";

/** Replaces only the captured response in a disposable parked run to challenge its committed finding. */
async function replaceReviewResponse(path: string, response: string) {
  const storage = await openRunStorage(path);
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    return await root.commit(async (tx) => {
      const state = await readTransactionalRun(tx, root.id);
      const review = state.attempts[0]?.review;
      assert.ok(review?.receipt.response);
      const previous = review.receipt.response;
      review.receipt.response = response;
      await writeRun(tx, root.id, state);
      return previous;
    }, ctx);
  } finally {
    await harness.close(ctx);
  }
}

test("commit of Review charge and scheduled Repair survives a process kill and two resumes", async (context) => {
  const run = await recoveryProject(context);
  const interrupted = run.startRun(false, true);
  const marker = await event(interrupted.marker);
  const killed = await interrupted.done;
  assert.ok(killed.killed && killed.code !== 0, killed.stderr);
  const before = run.provider.requests.length;
  assert.equal(before, 6, "no Repair request before committed-boundary interruption");
  const continued = await run.resume(marker.runId).done;
  const resumed = continued.stdout.trim() ? reportOf(continued.stdout) : undefined;
  assert.equal(
    continued.code,
    0,
    `${continued.stderr}\n${JSON.stringify({
      status: resumed?.status,
      executions: resumed?.executions,
      held: resumed?.budget.held,
      settled: resumed?.budget.settled,
      remaining: resumed?.budget.remaining,
    })}`,
  );
  assert.ok(resumed);
  const accepted = resumed;
  assert.equal(accepted.runId, marker.runId);
  assert.equal(accepted.repairTask, marker.repairTask);
  assert.equal(accepted.repairs, 1);
  assert.equal(accepted.repairCause?.digest, accepted.attempts[0]?.review?.result?.digest);
  const spent = { limit: 1, used: 1, remaining: 0 };
  assert.deepEqual(accepted.traversals, { repair: spent, run: spent });
  assert.ok(accepted.budget.remaining > 0);
  assert.equal(accepted.executions.length, 1);
  assert.equal(accepted.attempts.length, 2);
  const b = accepted.attempts[1];
  assert.ok(b);
  assert.equal(editCount(b.root), 1);
  assert.deepEqual(
    b.checks.map((check) => check.passed),
    [true, true],
  );
  assert.equal(b.review?.result?.decision, "approved");
  assert.equal(run.provider.requests.filter(repairFollowup).length, 1);
  const second = await run.resume(marker.runId).done;
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(reportOf(second.stdout), accepted);
  assert.deepEqual(
    readFileSync(join(run.target.project, "src/quantity.mjs")),
    run.target.sourceBytes,
  );
  assert.equal(run.provider.requests.length, 10);
});

test("interrupted SDK edit parks until explicit retry from sealed A under a fresh generation", async (context) => {
  const editObserved = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let held = false;
  const run = await recoveryProject(context, "durable-repair", async (body) => {
    if (!held && repairFollowup(body)) {
      held = true;
      editObserved.resolve();
      await release.promise;
    }
  });
  context.after(() => release.resolve());
  const initial = run.startRun();
  const marker = await event(initial.marker);
  await event(editObserved.promise);
  const oldRoot = join(run.target.state, marker.runId, "candidate-repair-1");
  assert.equal(editCount(oldRoot), 1);
  process.kill(marker.pid, "SIGKILL");
  release.resolve();
  const killed = await initial.done;
  assert.notEqual(killed.code, 0);
  const calls = run.provider.requests.length;
  const first = await run.resume(marker.runId).done;
  const parked = reportOf(first.stdout);
  assert.equal(parked.status, "interrupted");
  assert.equal(parked.repairs, 1);
  assert.equal(parked.traversals.repair.remaining, 0);
  assert.equal(parked.traversals.run.remaining, 0);
  assert.equal(parked.repairTask, marker.repairTask);
  assert.equal(parked.attempts.length, 1);
  assert.equal(parked.executions[0]?.status, "interrupted");
  assert.equal(parked.executions[0]?.effectStarted, true);
  assert.equal(parked.executions[0]?.restartCount, 1);
  assert.equal(parked.executions[0]?.observedDigest, digest(oldRoot));
  assert.equal(parked.pending?.kind, "retry-repair");
  assert.equal(parked.budget.held, 1);
  assert.equal(parked.pending?.generation, 1);
  assert.ok(parked.pending);
  const second = await run.resume(marker.runId).done;
  assert.deepEqual(reportOf(second.stdout), parked);
  assert.equal(run.provider.requests.length, calls);
  const stale = await run.resume(marker.runId, "wrong-token").done;
  assert.notEqual(stale.code, 0);
  assert.match(stale.stderr, /Incompatible or stale operator decision/u);

  const review = parked.attempts[0]?.review;
  assert.ok(review?.result);
  const store = join(run.target.state, marker.runId, "workflow.sqlite");
  const conflict = JSON.stringify({ binding: review.binding, decision: "approved" });
  const originalResponse = await replaceReviewResponse(store, conflict);
  const refused = await run.resume(marker.runId, parked.pending.token).done;
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /Acceptance Review result changed/u);
  assert.equal(run.provider.requests.length, calls);
  assert.equal(editCount(oldRoot), 1);
  await replaceReviewResponse(store, originalResponse);
  assert.deepEqual(reportOf((await run.resume(marker.runId).done).stdout), parked);

  const next = await run.resume(marker.runId, parked.pending.token).done;
  assert.equal(next.code, 0, next.stderr);
  const accepted = reportOf(next.stdout);
  const [a, b] = accepted.attempts;
  const [oldExecution, newExecution] = accepted.executions;
  assert.ok(a && b && oldExecution && newExecution);
  assert.equal(accepted.repairTask, marker.repairTask);
  assert.equal(accepted.repairs, 1);
  assert.equal(accepted.decisions.length, 1);
  assert.deepEqual(accepted.traversals, parked.traversals);
  assert.equal(accepted.budget.held, 1);
  assert.deepEqual(
    accepted.budget.reservations.filter((item) => item.status === "held"),
    parked.budget.reservations.filter((item) => item.status === "held"),
  );
  assert.deepEqual(
    accepted.budget.reservations.map((item) => item.sendId),
    run.provider.sendIds,
  );
  assert.equal(oldExecution.status, "interrupted");
  assert.equal(newExecution.status, "completed");
  assert.equal(newExecution.generation, 2);
  assert.notEqual(oldExecution.invocationId, newExecution.invocationId);
  assert.equal(b.implementation.invocationId, newExecution.invocationId);
  assert.equal(b.candidate.binding.parentDigest, a.candidate.digest);
  assert.notEqual(b.root, oldRoot);
  assert.equal(editCount(a.root), 0);
  assert.equal(editCount(oldRoot), 1);
  assert.equal(editCount(b.root), 1);
  assert.equal(run.provider.requests.filter(repairFollowup).length, 2);
  assert.equal(run.provider.requests.length, calls + 4);
  assert.deepEqual(
    b.checks.map((check) => check.passed),
    [true, true],
  );
  assert.equal(b.review?.result?.decision, "approved");

  // A late worker can affect only its retired workspace. Its old generation cannot publish.
  const oldFile = join(oldRoot, "src/quantity.mjs");
  const duplicateEdit = readFileSync(oldFile, "utf8").replace(
    "/* repair-effect */",
    "/* repair-effect */ /* repair-effect */",
  );
  const denied = retiredWrite(oldRoot, join(b.root, "src/quantity.mjs"), duplicateEdit);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr.toString(), /Path outside candidate/u);
  assert.equal(retiredWrite(oldRoot, oldFile, duplicateEdit).status, 0);
  assert.equal(editCount(oldRoot), 2);
  assert.equal(editCount(b.root), 1);
  const storage = await openRunStorage(join(run.target.state, marker.runId, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    const original = await readRun(harness, root.id, ctx);
    assert.throws(() => chargeRepair(original), /Repair allowance already charged/u);
    await assert.rejects(
      root.commit((tx) => commitRepair(tx, root.id, oldExecution, b), ctx),
      /Stale Repair ownership/u,
    );
    assert.deepEqual(await readRun(harness, root.id, ctx), original);
  } finally {
    await harness.close(ctx);
  }
  reproducePatch(run.target.project, run.target.base, b, join(run.target.state, "reproduced-b"));
  assert.deepEqual(reportOf((await run.resume(marker.runId).done).stdout), accepted);
  assert.equal(run.provider.requests.length, calls + 4);
});
