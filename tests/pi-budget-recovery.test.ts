import assert from "node:assert/strict";
import { test } from "node:test";
import { assertCounted, budgetProject } from "./fixtures/pi-budget.js";
import { event, reportOf } from "./fixtures/pi-recovery.js";

for (const interruption of ["kill", "close"] as const) {
  test(`production ${interruption} after final admitted POST preserves one held send on two resumes`, async (context) => {
    const received = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const run = await budgetProject(context, {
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
    } else {
      initial.close();
    }
    // The endpoint deliberately has not replied: graceful close must finish anyway.
    const stopped = await event(initial.done);
    assert.notEqual(stopped.code, 0);
    if (interruption === "close") {
      assert.match(stopped.stderr, /Durable graceful close completed/u);
    }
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
