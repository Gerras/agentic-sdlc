import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { controlAction } from "../v2/control.js";
import { assertCounted, budgetProject } from "./fixtures/pi-budget.js";
import { pilotFixture, reportPilot } from "./fixtures/pi-live-pilot.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

const interrupt = new URL("./fixtures/pi-control-interrupt.js", import.meta.url);
const heldIntervalMs = 2200;
const replayIntervalMs = 1100;

/** Reads the final native task duration from the interactive view, after any live frames. */
function finalElapsed(display: string) {
  const match = Array.from(display.matchAll(/Elapsed (\d+)s including waits/gu)).at(-1);
  assert.ok(match?.[1]);
  return Number(match[1]);
}

test("Diagnostic shutdown reasons cannot act as operator commands", () => {
  for (const reason of ["pause", "cancel"]) {
    assert.equal(controlAction(AbortSignal.abort(reason)), "close");
  }
});

test("9.1 redirected input refuses partial cancellation and accepts only complete lines", async (context) => {
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  context.after(() => release.resolve());
  const run = await budgetProject(context, {
    hook: async () => {
      received.resolve();
      await release.promise;
    },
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
    "2",
  ]);
  await event(received.promise);
  active.endInput("cancel");
  release.resolve();
  const result = await active.done;
  assert.equal(reportOf(result.stdout).status, "budget_blocked");
  assert.equal(run.provider.arrivals.length, 2);
  assert.doesNotMatch(result.stdout + result.stderr, /\[pi\]/u);
});

test("9.1 native terminal keys ignore paste and repeats, then confirm only the first action", async (context) => {
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  context.after(() => release.resolve());
  const run = await budgetProject(context, {
    preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
    env: { PI_TEST_STDOUT_TTY: "1", PI_TEST_STDIN_TTY: "1" },
    hook: async () => {
      received.resolve();
      await release.promise;
    },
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
    "1",
  ]);
  await event(received.promise);
  await delay(heldIntervalMs);
  active.input("\x1b[200~p\x18\x1b[201~\x1b[112;1:2u\x1b[112;1:3u\x18\x18p");
  const stopped = await event(active.done);
  release.resolve();
  assert.match(stopped.stderr, /Cancel requested/u);
  assert.doesNotMatch(stopped.stderr, /Pause requested/u);
  assert.equal(stopped.stderr.match(/Cancel requested/gu)?.length, 1);
  assert.match(stopped.stderr, /Elapsed \d+s including waits/u);
  assert.ok(finalElapsed(stopped.stderr) >= Math.floor(heldIntervalMs / 1000));
  assert.match(stopped.stderr, /Developer \| Remaining: Plan/u);
  assert.match(stopped.stdout, /"status": "cancelled"/u);
  assert.match(stopped.stdout, /"held": 1/u);
  assert.ok(stopped.stdout.includes("\x1b[?2004l"));
  assert.ok(stopped.stdout.indexOf("\x1b[?2004l") < stopped.stdout.indexOf("{"));
  assert.doesNotMatch(
    stopped.stdout + stopped.stderr,
    /synthetic-key|\[pi\] Role implementer|\.json".*private/u,
  );
  const { runId } = await event(active.admitted);
  await delay(replayIntervalMs);
  const replay = await run.resume(runId).done;
  assert.equal(finalElapsed(replay.stderr), finalElapsed(stopped.stderr));
  assert.equal(run.provider.arrivals.length, 1);
});

for (const crash of [false, true]) {
  test(`9.1 held Plan at the ceiling and dormant cancellation, crash=${crash}`, async (context) => {
    const received = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    context.after(() => release.resolve());
    const run = await budgetProject(context, {
      ...(crash ? { preload: interrupt } : {}),
      hook: async () => {
        received.resolve();
        await release.promise;
      },
    });
    const args = [
      "--project",
      run.target.project,
      "--revision",
      run.target.base,
      "--change",
      "fix-quantity",
      "--request-key",
      randomUUID(),
      "--max-submissions",
      "1",
      "--controls",
    ];
    const first = run.launch(args);
    const { runId } = await event(first.admitted);
    await event(received.promise);
    const busy = await run.launch(["--cancel", runId]).done;
    assert.equal(busy.code, 1);
    assert.equal(busy.stdout, "");
    assert.equal(run.provider.arrivals.length, 1);
    first.input("pause\n");
    const stopped = await event(first.done);
    assert.equal(stopped.code, 1, stopped.stderr);
    release.resolve();
    const history = ["--history", "--project", run.target.project, "--change", "fix-quantity"];
    if (crash) {
      assert.match(stopped.stderr, /Pause intent committed/u);
      assert.equal(stopped.stdout, "");
      assert.match((await run.launch(history).done).stdout, /"workflowStatus": "pausing"/u);
    }
    const paused = reportOf((crash ? await run.resume(runId).done : stopped).stdout);
    assert.equal(paused.status, "paused");
    assert.equal(paused.runId, runId);
    assert.equal(paused.budget.held, 1);
    assert.equal(paused.budget.remaining, 0);
    assert.equal(paused.plan, undefined);
    assertCounted(paused, run.provider.sendIds);
    assert.deepEqual(reportOf((await run.launch(args).done).stdout), paused);
    assert.match((await run.launch(history).done).stdout, /"workflowStatus": "paused"/u);
    const cancelled = await run.launch(["--cancel", runId]).done;
    assert.equal(cancelled.code, 1, cancelled.stderr);
    if (crash) {
      assert.match(cancelled.stderr, /Native abort committed/u);
      assert.equal(cancelled.stdout, "");
      assert.match((await run.launch(history).done).stdout, /"workflowStatus": "cancelling"/u);
      const lookup = reportOf((await run.launch(args).done).stdout);
      assert.equal(lookup.status, "cancelling");
      assert.deepEqual(lookup.budget, paused.budget);
    }
    const final = crash ? await run.resume(runId).done : cancelled;
    const result = reportOf(final.stdout);
    assert.equal(result.status, "cancelled");
    assert.equal(result.runId, runId);
    assert.deepEqual(result.budget, paused.budget);
    assert.deepEqual(result.decisions, []);
    assert.equal((await run.resume(runId).done).stdout, final.stdout);
    assert.equal((await run.launch(["--cancel", runId]).done).stdout, final.stdout);
    assert.equal(run.provider.arrivals.length, 1);
  });
}

test("9.1 cancellation of an authentication wait requires its route and never wakes it", async (context) => {
  const run = await pilotFixture(context);
  run.credentials("absent");
  const waiting = reportPilot((await run.start().done).stdout);
  assert.ok(waiting.authPending);
  run.credentials("expired");
  const wrong = await run.launch(["--cancel", waiting.runId]).done;
  assert.match(wrong.stderr, /Explicit delivery route/u);
  const cancelled = await run.launch(["--subscription-delivery", "--cancel", waiting.runId]).done;
  const result = reportPilot(cancelled.stdout);
  assert.equal(result.status, "cancelled");
  assert.equal(result.authPending, undefined);
  assert.deepEqual(result.budget, waiting.budget);
  assert.deepEqual(run.arrivals, []);
});

test("9.1 a paused approval stays scoped, and cancel retires the dormant child without signaling it", async (context) => {
  const run = await recoveryProject(context);
  const parked = reportOf((await run.startRun(true).done).stdout);
  assert.equal(parked.status, "waiting");
  assert.ok(parked.pending);
  const { runId, pending } = parked;
  const pause = run.launch(["--resume", runId, "--controls"]);
  pause.input("pause\n");
  const paused = reportOf((await pause.done).stdout);
  assert.equal(paused.status, "paused");
  assert.deepEqual(paused.pending, pending);
  const denied = await run.resume(runId, pending.token).done;
  assert.match(denied.stderr, /Resume the paused run before delivering/u);
  const lifted = reportOf((await run.resume(runId).done).stdout);
  assert.deepEqual(lifted, parked);
  const cancelled = reportOf((await run.launch(["--cancel", runId]).done).stdout);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.pending, undefined);
  assert.deepEqual(cancelled.repairCause, parked.repairCause);
  assert.deepEqual(cancelled.attempts, parked.attempts);
  assert.deepEqual(cancelled.budget, parked.budget);
  assert.deepEqual(cancelled.decisions, []);
  assert.deepEqual(cancelled.executions, []);
  const stale = await run.resume(runId, pending.token).done;
  assert.match(stale.stderr, /Incompatible or stale operator decision/u);
  assert.equal(run.provider.arrivals.length, 6);
});
