import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { alterEvidence } from "./fixtures/pi-evidence.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitRisk } from "./fixtures/pi-risk.js";

test("changed source after critical Architecture approval cannot reach Plan", async (t) => {
  const run = await recoveryProject(t, "high-approve", undefined, {
    preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
    env: { PI_TEST_KILL_AT: "Architecture approved" },
  });
  commitRisk(run.target, { tasks: { "1.1": "critical" } });
  const parked = reportOf((await run.startRun().done).stdout);
  assert.ok(parked.pending?.kind === "critical-edit");
  const { runId } = parked;
  const stopped = await run.resume(runId, `approve:${parked.pending.token}`).done;
  assert.match(stopped.stderr, /Architecture approved/u);
  assert.equal(run.provider.arrivals.length, 2);
  appendFileSync(join(run.target.state, runId, "candidate/src/quantity.mjs"), "// drift\n");
  const resumed = await run.resume(runId).done;
  assert.equal(resumed.code, 1);
  assert.equal(run.provider.arrivals.length, 2, resumed.stderr);
  assert.match(resumed.stderr, /Plan input changed before dispatch/u);
  assert.equal((await run.resume(runId).done).code, 1);
  assert.equal(run.provider.arrivals.length, 2);
});

for (const stale of [false, true]) {
  test(`Architecture checkpoint releases Plan only with its original receipt: stale=${stale}`, async (t) => {
    const run = await recoveryProject(t, "high-approve", undefined, {
      preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
      env: { PI_TEST_KILL_AT: "Architecture approved" },
    });
    commitRisk(run.target, { tasks: { "1.1": "high" } });
    const start = run.startRun();
    const { runId } = await event(start.admitted);
    const stopped = await start.done;
    assert.notEqual(stopped.code, 0);
    assert.match(stopped.stderr, /Architecture approved/u);
    assert.equal(run.provider.arrivals.length, 2);
    if (stale) {
      await alterEvidence(join(run.target.state, runId), (state) => {
        assert.ok(state.architecture?.result);
        state.architecture.receipt.response = "{}";
      });
    }
    const resumed = await run.resume(runId).done;
    if (stale) {
      assert.equal(resumed.code, 1);
      assert.doesNotMatch(resumed.stdout, /Architecture approved/u);
      assert.equal(run.provider.arrivals.length, 2);
    } else {
      const report = reportOf(resumed.stdout);
      assert.equal(report.plan?.receipt.role, "planner");
      assert.equal(report.attempts[0]?.review?.result?.decision, "approved");
      assert.equal((await run.resume(runId).done).stdout, resumed.stdout);
      assert.equal(run.provider.arrivals.length, 10);
    }
  });
}
