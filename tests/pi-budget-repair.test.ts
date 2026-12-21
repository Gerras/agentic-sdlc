import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertCounted, budgetProject } from "./fixtures/pi-budget.js";
import { editCount, event, repairFollowup, reportOf } from "./fixtures/pi-recovery.js";

for (const interruption of ["kill", "close"] as const) {
  test(`7.1 Repair memo recovers at the inference ceiling after ${interruption} and refuses the retry`, async (context) => {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const run = await budgetProject(context, {
      mode: "durable-repair",
      hook: async (body) => {
        if (repairFollowup(body)) {
          reached.resolve();
          await release.promise;
        }
      },
    });
    context.after(() => release.resolve());
    const initial = run.start(8, interruption === "close");
    const admission = await event(initial.admitted);
    await event(reached.promise);
    const directory = join(run.target.state, admission.runId);
    const oldRoot = join(directory, "candidate-repair-1");
    assert.equal(editCount(oldRoot), 1);
    assert.equal(run.provider.requests.length, 8);
    if (interruption === "kill") {
      process.kill(admission.pid, "SIGKILL");
    } else {
      initial.close();
    }
    const stopped = await event(initial.done);
    assert.notEqual(stopped.code, 0);
    if (interruption === "close") {
      assert.match(stopped.stderr, /Durable graceful close completed/u);
    }
    release.resolve();

    const first = await run.resume(admission.runId).done;
    assert.equal(first.code, 1, first.stderr);
    const parked = reportOf(first.stdout);
    assert.equal(parked.status, "interrupted");
    assert.equal(parked.attempts.length, 1);
    assert.equal(parked.executions.length, 1);
    assert.equal(parked.executions[0]?.status, "interrupted");
    assert.equal(parked.executions[0]?.effectStarted, true);
    assert.equal(parked.executions[0]?.restartCount, interruption === "kill" ? 1 : 0);
    assert.equal(parked.pending?.kind, "retry-repair");
    assert.ok(parked.pending);
    assert.equal(parked.budget.held, 1);
    assert.equal(parked.budget.remaining, 0);
    assert.match(parked.budgetBlocker ?? "", /remaining capacity/u);
    assertCounted(parked, run.provider.sendIds);
    const second = await run.resume(admission.runId).done;
    assert.deepEqual(reportOf(second.stdout), parked);
    const refused = await run.resume(admission.runId, parked.pending.token).done;
    assert.equal(refused.code, 1, refused.stderr);
    assert.deepEqual(reportOf(refused.stdout), parked);
    assert.equal(run.provider.requests.length, 8);
    assert.equal(editCount(oldRoot), 1);
    assert.ok(!existsSync(join(directory, "candidate-repair-2")));
    assert.deepEqual(parked.decisions, []);
  });
}
