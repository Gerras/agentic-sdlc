import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertCounted, budgetProject } from "./fixtures/pi-budget.js";
import { event, reportOf } from "./fixtures/pi-recovery.js";

for (const interruption of ["kill", "close", "SIGINT", "SIGTERM"] as const) {
  test(`production ${interruption} after final admitted POST preserves one held send on two resumes`, async (context) => {
    const received = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const directory = mkdtempSync(join(tmpdir(), "pi-signal-"));
    context.after(() => rmSync(directory, { recursive: true, force: true }));
    const signalFile = join(directory, "deliver");
    const signal = interruption === "SIGINT" || interruption === "SIGTERM";
    const windowsEvent = signal && process.platform === "win32";
    const run = await budgetProject(context, {
      ...(windowsEvent
        ? {
            preload: new URL("./fixtures/pi-process-signal.js", import.meta.url),
            env: { PI_TEST_SIGNAL_FILE: signalFile, PI_TEST_SIGNAL: interruption },
          }
        : {}),
      hook: async () => {
        received.resolve();
        await release.promise;
      },
    });
    context.after(() => release.resolve());
    const initial = run.start(1, interruption === "close");
    const admission = await event(initial.admitted);
    await event(received.promise);
    assert.equal(run.provider.requests.length, 1);
    assert.ok(run.provider.sendIds[0]);
    if (interruption === "kill") {
      process.kill(admission.pid, "SIGKILL");
    } else if (interruption === "close") {
      initial.close();
    } else if (windowsEvent) {
      writeFileSync(signalFile, "deliver");
    } else {
      process.kill(admission.pid, interruption);
    }
    // The endpoint deliberately has not replied: graceful close must finish anyway.
    const stopped = await event(initial.done);
    assert.notEqual(stopped.code, 0);
    if (interruption !== "kill") {
      assert.match(stopped.stderr, /Durable graceful close completed/u);
      if (windowsEvent) {
        assert.match(stopped.stderr, /Qualification process event/u);
      }
    }
    rmSync(signalFile, { force: true });
    release.resolve();
    const resumed = await run.resume(admission.runId).done;
    assert.equal(resumed.code, 1, resumed.stderr);
    const report = reportOf(resumed.stdout);
    assert.equal(report.runId, admission.runId);
    assert.equal(report.status, "budget_blocked");
    assert.equal(report.plan, undefined);
    assert.deepEqual(report.attempts, []);
    assert.equal(report.budget.maximumSubmissions, 1);
    assert.equal(report.budget.held, 1);
    assert.equal(report.budget.settled, 0);
    assert.equal(report.budget.reservations[0]?.httpStatus, null);
    assert.equal(report.budget.reservations[0]?.usage, null);
    assert.equal(report.budget.reservations[0]?.role, "planner");
    assertCounted(report, run.provider.sendIds);
    const second = await run.resume(admission.runId).done;
    assert.equal(second.code, 1, second.stderr);
    assert.deepEqual(reportOf(second.stdout), report);
    assert.equal(run.provider.requests.length, 1);
  });
}

test("a final held Implement send retires its original writer without creating a successor", async (context) => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const run = await budgetProject(context, {
    hook: async (body) => {
      if (
        body.includes("Implement this approved OpenSpec task") ||
        body.includes("Implement this approved task")
      ) {
        reached.resolve();
        await release.promise;
      }
    },
  });
  context.after(() => release.resolve());
  const initial = run.start(3, true);
  const admitted = await event(initial.admitted);
  await event(reached.promise);
  initial.close();
  assert.match((await event(initial.done)).stderr, /Durable graceful close completed/u);
  release.resolve();
  const resumed = await run.resume(admitted.runId).done;
  assert.equal(resumed.code, 1, resumed.stderr);
  const parked = reportOf(resumed.stdout);
  assert.equal(parked.status, "budget_blocked");
  assert.equal(parked.implementations.length, 1);
  assert.equal(parked.implementations[0]?.status, "interrupted");
  assert.equal(parked.implementations[0]?.effectStarted, true);
  assert.equal(parked.attempts.length, 0);
  assert.equal(parked.budget.remaining, 0);
  assert.equal(parked.budget.held, 1);
  assert.equal(existsSync(join(run.target.state, admitted.runId, "candidate-implement-2")), false);
  assertCounted(parked, run.provider.sendIds);
  assert.equal(run.provider.requests.length, 3);
  assert.deepEqual(reportOf((await run.resume(admitted.runId).done).stdout), parked);
  assert.equal(run.provider.requests.length, 3);
});

test("a committed approved candidate completes deferred checks at the ceiling with a historical hold", async (context) => {
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let first = true;
  const run = await budgetProject(context, {
    mode: "correct-first",
    preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
    env: { PI_TEST_KILL_AT: "Review approved" },
    hook: async () => {
      if (first) {
        first = false;
        received.resolve();
        await release.promise;
      }
    },
  });
  context.after(() => release.resolve());
  const initial = run.start(7, true);
  const { runId } = await event(initial.admitted);
  await event(received.promise);
  initial.close();
  assert.match((await event(initial.done)).stderr, /Durable graceful close completed/u);
  release.resolve();
  const approved = await run.resume(runId).done;
  assert.notEqual(approved.code, 0);
  assert.match(approved.stderr, /Review approved [0-9a-f-]+ PID \d+/u);
  assert.equal(run.provider.arrivals.length, 7);
  const resumed = await run.resume(runId).done;
  assert.equal(resumed.code, 0, resumed.stderr);
  const report = reportOf(resumed.stdout);
  assert.equal(report.status, "accepted");
  assert.equal(report.budget.remaining, 0);
  assert.equal(report.budget.held, 1);
  assert.equal(report.budget.settled, 6);
  assert.deepEqual(
    report.attempts[0]?.checks.map((check) => [check.name, check.passed]),
    [
      ["quantity", true],
      ["blank", true],
    ],
  );
  assertCounted(report, run.provider.sendIds);
  assert.deepEqual(reportOf((await run.resume(runId).done).stdout), report);
  assert.equal(run.provider.arrivals.length, 7);
});
