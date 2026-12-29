import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { alterEvidence } from "./fixtures/pi-evidence.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitFixture } from "./fixtures/pi-risk.js";

/** Receives approval for exactly the revised split with one unused run traversal. */
async function propose(run: Awaited<ReturnType<typeof recoveryProject>>) {
  const start = [
    "--project",
    run.target.project,
    "--change",
    change,
    "--await-plan-approval",
    "--max-traversals",
    "2",
  ];
  const { runId, pending } = reportOf((await run.launch(start).done).stdout);
  assert.ok(pending?.kind === "approve-plan");
  const revised = reportOf((await run.resume(runId, `revise:${pending.token}`).done).stdout);
  assert.ok(revised.pending?.kind === "approve-plan" && revised.pending.split);
  assert.equal(run.provider.arrivals.length, 4);
  return { runId, revised, approve: `approve:${revised.pending.token}` };
}

test("lost approval and prerequisite replies recover the same split without another effect", async (t) => {
  const run = await recoveryProject(t, "split-proposal", undefined, {
    preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
    env: { PI_TEST_KILL_AT: "Split handoff" },
  });
  const { runId, revised, approve } = await propose(run);
  const interrupted = await run.resume(runId, approve).done;
  assert.match(interrupted.stderr, /Split approved/u);
  const approved = reportOf((await run.resume(runId, approve).done).stdout);
  assert.deepEqual(approved.split, {
    planDigest: revised.plan?.accepted.digest,
    approved: true,
    prerequisiteId: "1.1",
    childId: "1.2",
    prerequisiteVerified: false,
  });
  assert.equal(approved.resumeRequired, true);
  assert.equal(approved.implementations.length, 0);
  assert.equal(approved.decisions.length, 2);
  assert.equal(run.provider.arrivals.length, 4);

  const handoff = await run.resume(runId).done;
  assert.match(handoff.stderr, /Prerequisite committed/u);
  const observed = reportOf((await run.resume(runId, approve).done).stdout);
  assert.equal(observed.split?.prerequisiteVerified, true);
  assert.equal(observed.implementations.length, 1);
  assert.equal(observed.attempts.length, 0);
  assert.ok(observed.prerequisite && !observed.acceptance);
  assert.deepEqual(observed.decisions, approved.decisions);
  assert.equal(run.provider.arrivals.length, 8);
  assert.deepEqual(reportOf((await run.resume(runId, approve).done).stdout), observed);

  const completed = await run.resume(runId).done;
  assert.equal(completed.code, 0, completed.stderr);
  const final = reportOf(completed.stdout);
  assert.deepEqual(final.prerequisite, observed.prerequisite);
  assert.deepEqual(final.decisions, approved.decisions);
  assert.deepEqual(final.traversals, approved.traversals);
  assert.deepEqual(
    final.implementations.map(({ taskId }) => taskId),
    ["1.1", "1.2"],
  );
  assert.equal((await run.resume(runId, approve).done).stdout, completed.stdout);
  assert.equal(run.provider.arrivals.length, 12);
});

test("a substituted prerequisite producer cannot release a child", async (t) => {
  const run = await recoveryProject(t, "split-proposal", undefined, {
    preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
    env: { PI_TEST_KILL_AT: "Prerequisite committed" },
  });
  const { runId, approve } = await propose(run);
  assert.match((await run.resume(runId, approve).done).stderr, /Prerequisite committed/u);
  await alterEvidence(join(run.target.state, runId), (state) => {
    assert.ok(state.prerequisite);
    state.prerequisite.implementation.sessionId = "substituted";
  });
  for (const _ of [1, 2]) {
    const refused = await run.resume(runId).done;
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /Stale split prerequisite checkpoint/u);
    assert.equal(run.provider.arrivals.length, 8);
  }
});

for (const failure of ["check", "review"] as const) {
  test(`a failed cumulative ${failure} cannot spend the spare traversal on Repair`, async (t) => {
    const run = await recoveryProject(
      t,
      "split-proposal",
      undefined,
      failure === "review"
        ? { findingObservation: "The missing-value behavior needs revision." }
        : undefined,
    );
    if (failure === "check") {
      const path = "checks/quantity.test.mjs";
      const source = readFileSync(join(run.target.project, path), "utf8");
      commitFixture(
        run.target,
        path,
        source.replace("formatQuantity(0)", "formatQuantity(undefined)"),
      );
    }
    const { runId, approve } = await propose(run);
    const result = await run.resume(runId, approve).done;
    const final = reportOf(result.stdout);
    assert.equal(final.status, "unverified");
    assert.equal(final.traversals.run.remaining, 1);
    assert.equal(final.repairs, 0);
    assert.equal(final.repairTask, undefined);
    assert.equal(final.acceptance, undefined);
    assert.ok(final.prerequisite);
    const [child] = final.attempts;
    assert.ok(child);
    if (failure === "check") {
      assert.deepEqual(
        child.checks.map(({ outcome }) => outcome),
        ["assertion_failed", "passed"],
      );
      assert.equal(child.review, undefined);
      assert.equal(final.reason, "Split checks did not pass. Developer review required.");
    } else {
      assert.equal(child.review?.result?.decision, "changes_requested");
    }
    assert.equal((await run.resume(runId).done).stdout, result.stdout);
    assert.equal(run.provider.arrivals.length, failure === "check" ? 10 : 12);
  });
}
