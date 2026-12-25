import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { assertCounted } from "./fixtures/pi-budget.js";
import {
  checkInputs,
  docker,
  qualifyCheck,
  startedContainer,
} from "./fixtures/pi-check-process.js";
import {
  editCount,
  event,
  recoveryProject,
  repairFollowup,
  reportOf,
} from "./fixtures/pi-recovery.js";

const delayMs = 12_000;
const heldImplementMs = 2200;

test("9.1 terminal pause after Implement retires the writer before continuing in a new checkout", async (context) => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  context.after(() => release.resolve());
  let received = 0;
  const run = await recoveryProject(
    context,
    "approve",
    async () => {
      received++;
      if (received === 4) {
        reached.resolve();
        await release.promise;
      }
    },
    {
      preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
      env: { PI_TEST_STDOUT_TTY: "1", PI_TEST_STDIN_TTY: "1" },
    },
  );
  const inputs = [
    "--project",
    run.target.project,
    "--revision",
    run.target.base,
    "--change",
    "fix-quantity",
    "--controls",
    "--max-submissions",
    "8",
    "--request-key",
    "pause-initial-writer",
  ];
  const active = run.launch(inputs);
  const { runId } = await event(active.admitted);
  await event(reached.promise);
  const directory = join(run.target.state, runId);
  const source = join(directory, "candidate", "src", "quantity.mjs");
  const edited = readFileSync(source);
  assert.ok(!edited.equals(readFileSync(join(run.target.project, "src", "quantity.mjs"))));
  await delay(heldImplementMs);
  active.input("\x1b[200~\x18\x1b[201~p");
  const stopped = await event(active.done);
  release.resolve();
  assert.equal(stopped.code, 1, stopped.stderr);
  assert.match(stopped.stderr, /Pause requested[\s\S]*Pause confirmed/u);
  assert.match(stopped.stderr, /Implementation paused. Resume to retry in a fresh workspace/u);
  const elapsed = Array.from(stopped.stderr.matchAll(/Elapsed (\d+)s including waits/gu)).at(-1);
  assert.ok(Number(elapsed?.[1]) >= Math.floor(heldImplementMs / 1000));
  assert.equal(stopped.stderr.match(/Run admitted/gu)?.length, 1);
  const path = join(directory, "report.json");
  const paused = reportOf(readFileSync(path, "utf8"));
  assert.equal(paused.status, "paused");
  assert.equal(paused.budget.held, 1);
  assert.equal(paused.implementations.length, 1);
  assert.equal(paused.attempts.length, 0);
  const replay = await run.launch(inputs).done;
  assert.match(replay.stdout, /"status": "paused"/u);
  assert.match(replay.stderr, /Elapsed \d+s including waits/u);
  assert.equal(received, 4);
  const resumed = await run.resume(runId).done;
  assert.equal(resumed.code, 0, resumed.stderr);
  const accepted = reportOf(readFileSync(path, "utf8"));
  assert.equal(accepted.status, "accepted");
  assert.deepEqual(
    accepted.implementations.map((item) => item.status),
    ["interrupted", "completed"],
  );
  assert.equal(accepted.attempts.length, 1);
  assert.equal(accepted.repairs, 0);
  assert.deepEqual(readFileSync(source), edited);
  assert.equal(received, 8);
  assertCounted(accepted, run.provider.sendIds);
});

for (const action of ["pause", "cancel"]) {
  test(`9.1 ${action} during the real isolated check reconciles its process`, async (context) => {
    const run = await recoveryProject(context, "approve");
    qualifyCheck(
      run.target,
      "async () => { await new Promise(resolve => setTimeout(resolve, " +
        delayMs +
        ')); assert.equal(formatQuantity(0), "0"); }',
    );
    const active = run.launch([
      "--project",
      run.target.project,
      "--revision",
      run.target.base,
      "--change",
      "fix-quantity",
      "--controls",
    ]);
    const { runId } = await event(active.admitted);
    const container = await startedContainer(runId);
    active.input(`${action}\n`);
    const stopped = await event(active.done);
    assert.equal(stopped.code, 1, stopped.stderr);
    const result = reportOf(stopped.stdout);
    assert.equal(result.status, action === "pause" ? "paused" : "cancelled");
    assert.equal(result.attempts[0]?.checks.length, 0);
    assert.equal(run.provider.arrivals.length, 4);
    assert.equal(docker("ps", "-aq", "--filter", `id=${container.id}`), "");
    const directory = join(run.target.state, runId);
    assert.equal(checkInputs(directory).length, 1);
    if (action === "cancel") {
      assert.equal(result.activeCheck, undefined);
      assert.equal(result.cancelledCheck?.container, container.id);
      assert.equal((await run.resume(runId).done).stdout, stopped.stdout);
      assert.equal(run.provider.arrivals.length, 4);
      return;
    }
    assert.equal(result.activeCheck?.container, container.id);
    const resumed = await run.resume(runId).done;
    assert.equal(resumed.code, 0, resumed.stderr);
    const accepted = reportOf(resumed.stdout);
    assert.equal(accepted.status, "accepted");
    assert.equal(accepted.attempts[0]?.candidate.digest, result.attempts[0]?.candidate.digest);
    const receipt = accepted.attempts[0]?.checks[0];
    assert.equal(receipt?.launch.prior[0]?.container, container.id);
    assert.notEqual(receipt?.container, container.id);
    assert.equal(checkInputs(directory).length, 2);
    assert.equal(run.provider.arrivals.length, 6);
    const report = readFileSync(accepted.reportPath);
    const afterTerminal = await run.launch(["--cancel", runId]).done;
    assert.equal(afterTerminal.stdout, resumed.stdout);
    assert.deepEqual(readFileSync(accepted.reportPath), report);
    assert.equal(run.provider.arrivals.length, 6);
  });
}

for (const action of ["pause", "cancel"]) {
  test(`9.1 ${action} after the SDK Repair edit protects the original generation`, async (context) => {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    context.after(() => release.resolve());
    let held = false;
    const run = await recoveryProject(context, "durable-repair", async (body) => {
      if (repairFollowup(body) && !held) {
        held = true;
        reached.resolve();
        await release.promise;
      }
    });
    const active = run.launch([
      "--project",
      run.target.project,
      "--revision",
      run.target.base,
      "--change",
      "fix-quantity",
      "--controls",
      "--max-submissions",
      "14",
    ]);
    const { runId } = await event(active.admitted);
    await event(reached.promise);
    const oldRoot = join(run.target.state, runId, "candidate-repair-1");
    assert.equal(editCount(oldRoot), 1);
    active.input(`${action}\n`);
    const stopped = await event(active.done);
    assert.equal(stopped.code, 1, stopped.stderr);
    release.resolve();
    const result = reportOf(stopped.stdout);
    assert.equal(result.status, action === "pause" ? "paused" : "cancelled");
    assert.equal(result.budget.held, 1);
    assertCounted(result, run.provider.sendIds);
    assert.equal(result.repairs, 1);
    assert.equal(result.attempts.length, 1);
    if (action === "cancel") {
      assert.equal(result.executions[0]?.status, "interrupted");
      assert.equal((await run.resume(runId).done).stdout, stopped.stdout);
      assert.equal(run.provider.arrivals.length, 8);
      return;
    }
    const parked = reportOf((await run.resume(runId).done).stdout);
    assert.equal(parked.status, "interrupted");
    assert.equal(parked.pending?.kind, "retry-repair");
    assert.ok(parked.pending);
    assert.deepEqual(parked.budget, result.budget);
    const stale = await run.resume(runId, "bad-token").done;
    assert.match(stale.stderr, /Incompatible or stale operator decision/u);
    assert.equal(run.provider.arrivals.length, 8);
    const retried = await run.resume(runId, parked.pending.token).done;
    assert.equal(retried.code, 0, retried.stderr);
    const accepted = reportOf(retried.stdout);
    assert.equal(accepted.status, "accepted");
    assert.equal(accepted.repairs, 1);
    assert.equal(accepted.decisions.length, 1);
    assert.equal(accepted.executions.length, 2);
    assert.equal(accepted.executions[1]?.generation, 2);
    assert.equal(editCount(oldRoot), 1);
    assert.equal(editCount(accepted.executions[1].root), 1);
    assert.equal(accepted.budget.held, 1);
    assert.equal(run.provider.arrivals.length, 12);
    assertCounted(accepted, run.provider.sendIds);
    assert.equal((await run.resume(runId, parked.pending.token).done).code, 1);
    assert.equal(run.provider.arrivals.length, 12);
  });
}
