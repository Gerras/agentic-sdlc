import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import type { Attempt } from "../v2/attempt.js";
import { digest, seal } from "../v2/candidate.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { commitImplementation, grantImplementationWrite } from "../v2/implementation-state.js";
import type { WriterExecution } from "../v2/workflow-state.js";
import { commitRepair, grantRepairWrite, readRun } from "../v2/workflow-state.js";
import { editCount, event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

const pollMs = 50;
const deadlineMs = 60_000;

/** Waits for a timing marker written by the real worker at its file operation boundary. */
async function waitFor(path: string) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      return;
    }
    await setTimeout(pollMs);
  }
  throw new Error(`Worker did not reach ${path}`);
}

/** Submits a stale envelope matching the actual retired bytes and generation's producer identity. */
function lateResult(accepted: Attempt, retired: WriterExecution, base: string): Attempt {
  return {
    ...accepted,
    root: retired.root,
    candidate: {
      ...seal(retired.root, base),
      binding: { ...accepted.candidate.binding, invocationId: retired.invocationId },
    },
    implementation: { ...accepted.implementation, invocationId: retired.invocationId },
  };
}

test("an admitted native worker write survives transfer only in its retired workspace", async (context) => {
  const run = await recoveryProject(context, "durable-repair", undefined, {
    preload: new URL("./fixtures/pi-hold-worker.js", import.meta.url),
  });
  const initial = run.startRun();
  const admitted = await event(initial.admitted);
  await event(initial.marker);
  const oldRoot = join(run.target.state, admitted.runId, "candidate-repair-1");
  const admittedFile = join(oldRoot, ".write-admitted");
  const release = join(oldRoot, ".release-write");
  await Promise.race([
    waitFor(admittedFile),
    initial.done.then((result) => {
      throw new Error(`CLI exited before worker admission: ${result.stderr} ${result.stdout}`);
    }),
  ]);
  context.after(() => {
    if (existsSync(oldRoot)) {
      writeFileSync(release, "1");
    }
  });
  assert.equal(editCount(oldRoot), 0);
  const oldPid = Number(readFileSync(admittedFile, "utf8"));
  assert.ok(oldPid > 0);
  process.kill(admitted.pid, "SIGKILL");
  assert.notEqual((await initial.done).code, 0);
  const parked = reportOf((await run.resume(admitted.runId).done).stdout);
  assert.equal(parked.status, "interrupted");
  assert.equal(parked.executions[0]?.effectStarted, true);
  assert.equal(parked.pending?.kind, "retry-repair");
  assert.ok(parked.pending);
  const next = await run.resume(admitted.runId, parked.pending.token).done;
  assert.equal(next.code, 0, next.stderr);
  const accepted = reportOf(next.stdout);
  const [a, b] = accepted.attempts;
  const [oldExecution, newExecution] = accepted.executions;
  assert.ok(a && b && oldExecution && newExecution);
  assert.equal(accepted.runId, admitted.runId);
  assert.equal(newExecution.generation, 2);
  assert.equal(newExecution.status, "completed");
  assert.equal(accepted.repairs, 1);
  assert.equal(editCount(b.root), 1);
  assert.equal(editCount(oldRoot), 0);
  const sealed = digest(b.root);
  const patch = readFileSync(b.patchPath);
  writeFileSync(release, "1");
  await waitFor(join(oldRoot, ".write-finished"));
  assert.equal(editCount(oldRoot), 1);
  assert.equal(editCount(b.root), 1);
  assert.equal(digest(b.root), sealed);
  assert.deepEqual(readFileSync(b.patchPath), patch);
  assert.equal(digest(a.root), a.candidate.digest);

  const storage = await openRunStorage(join(run.target.state, admitted.runId, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    const original = await readRun(harness, root.id, ctx);
    await assert.rejects(
      root.commit((tx) => grantRepairWrite(tx, root.id, oldExecution), ctx),
      /Stale Repair ownership/u,
    );
    await assert.rejects(
      root.commit(
        (tx) =>
          commitRepair(tx, root.id, oldExecution, lateResult(b, oldExecution, run.target.base)),
        ctx,
      ),
      /Stale Repair ownership/u,
    );
    assert.deepEqual(await readRun(harness, root.id, ctx), original);
  } finally {
    await harness.close(ctx);
  }
  assert.deepEqual(reportOf((await run.resume(admitted.runId).done).stdout), accepted);
});

test("a partially edited initial implementation is retired before a fresh pinned writer takes over", async (context) => {
  const run = await recoveryProject(context, "implement-handoff", undefined, {
    preload: new URL("./fixtures/pi-hold-worker.js", import.meta.url),
  });
  const initial = run.startRun();
  const admitted = await event(initial.admitted);
  const directory = join(run.target.state, admitted.runId);
  const oldRoot = join(directory, "candidate");
  const source = join(oldRoot, "src", "quantity.mjs");
  const release = join(oldRoot, ".release-write");
  context.after(() => {
    if (existsSync(oldRoot)) {
      writeFileSync(release, "1");
    }
  });
  await Promise.race([
    waitFor(join(oldRoot, ".write-admitted")),
    initial.done.then((result) => {
      throw new Error(
        `CLI exited before initial worker admission: ${result.stderr} ${result.stdout}`,
      );
    }),
  ]);
  assert.match(readFileSync(source, "utf8"), /retired-effect/u);
  assert.match(readFileSync(source, "utf8"), /return "wrong"/u);
  process.kill(admitted.pid, "SIGKILL");
  assert.notEqual((await initial.done).code, 0);
  const resumed = await run.resume(admitted.runId).done;
  assert.equal(resumed.code, 0, resumed.stderr);
  const accepted = reportOf(resumed.stdout);
  assert.equal(accepted.runId, admitted.runId);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.repairs, 0);
  assert.equal(accepted.attempts.length, 1);
  const [retired, current] = accepted.implementations;
  const candidate = accepted.attempts[0];
  assert.ok(retired && current && candidate);
  assert.equal(retired.root, oldRoot);
  assert.equal(retired.status, "interrupted");
  assert.equal(retired.effectStarted, true);
  assert.equal(current.generation, 2);
  assert.equal(current.status, "completed");
  assert.notEqual(current.root, oldRoot);
  assert.equal(candidate.root, current.root);
  assert.equal(candidate.implementation.invocationId, current.invocationId);
  assert.equal(candidate.candidate.binding.invocationId, current.invocationId);
  const acceptedFile = join(candidate.root, "src", "quantity.mjs");
  assert.match(readFileSync(acceptedFile, "utf8"), /current-effect/u);
  assert.doesNotMatch(readFileSync(acceptedFile, "utf8"), /retired-effect/u);
  const sealed = digest(candidate.root);
  const patch = readFileSync(candidate.patchPath);
  writeFileSync(release, "1");
  await waitFor(join(oldRoot, ".write-finished"));
  assert.match(readFileSync(source, "utf8"), /retired-effect.*return String\(quantity\)/u);
  assert.equal(digest(candidate.root), sealed);
  assert.deepEqual(readFileSync(candidate.patchPath), patch);
  assert.equal(run.provider.requests.length, 7);
  const storage = await openRunStorage(join(directory, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    const original = await readRun(harness, root.id, ctx);
    await assert.rejects(
      root.commit((tx) => grantImplementationWrite(tx, root.id, retired), ctx),
      /Stale Implement ownership/u,
    );
    await assert.rejects(
      root.commit(
        (tx) =>
          commitImplementation(
            tx,
            root.id,
            retired,
            lateResult(candidate, retired, run.target.base),
          ),
        ctx,
      ),
      /Stale Implement ownership/u,
    );
    assert.deepEqual(await readRun(harness, root.id, ctx), original);
  } finally {
    await harness.close(ctx);
  }
  assert.deepEqual(reportOf((await run.resume(admitted.runId).done).stdout), accepted);
});
