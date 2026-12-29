import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { alterEvidence } from "./fixtures/pi-evidence.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("a changed decision after the revision charge cannot reach the fresh Plan", async (t) => {
  const run = await recoveryProject(t, "approve", undefined, {
    preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
    env: { PI_TEST_KILL_AT: "Plan revision committed" },
  });
  const start = ["--project", run.target.project, "--change", change, "--await-plan-approval"];
  const { runId, pending } = reportOf((await run.launch(start).done).stdout);
  assert.ok(pending?.kind === "approve-plan");
  const interrupted = await run.launch([
    "--resume",
    runId,
    "--decision",
    `revise:${pending.token}`,
    "--feedback",
    "accepted text",
  ]).done;
  assert.match(interrupted.stderr, /Plan revision committed/u);
  await alterEvidence(join(run.target.state, runId), (state) => {
    const decision = state.decisions.at(-1);
    assert.equal(decision?.feedback, "accepted text");
    assert.ok(decision);
    decision.feedback = "different text";
  });
  const refused = await run.resume(runId).done;
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Plan revision decision changed after signaling/u);
  assert.equal((await run.resume(runId).done).code, 1);
  assert.equal(run.provider.arrivals.length, 2);
});

test("a revision uses the reviewed Plan and feedback, then requires its own approval", async (t) => {
  const run = await recoveryProject(t, "approve");
  const start = ["--project", run.target.project, "--change", change, "--await-plan-approval"];
  const first = reportOf((await run.launch(start).done).stdout);
  assert.ok(first.pending?.kind === "approve-plan" && first.plan);
  const { runId, pending } = first;
  const feedback = "Check how the renderer preserves stored zero.";
  const revise = [
    "--resume",
    runId,
    "--decision",
    `revise:${pending.token}`,
    "--feedback",
    feedback,
  ];
  const revised = reportOf((await run.launch(revise).done).stdout);
  assert.ok(revised.pending?.kind === "approve-plan" && revised.plan);
  assert.deepEqual(revised.replan?.previousPlan, first.plan);
  assert.notEqual(revised.plan.receipt.sessionId, first.plan.receipt.sessionId);
  assert.notEqual(revised.pending.invocationId, pending.invocationId);
  assert.deepEqual(revised.pending.scope, pending.scope);
  assert.deepEqual(revised.pending.choices, ["approve", "stop"]);
  assert.deepEqual(revised.implementations, []);
  assert.deepEqual(revised.decisions, [{ ...pending, action: "revise", feedback }]);
  assert.equal(revised.traversals.run.used, 1);
  const request: unknown = JSON.parse(revised.plan.receipt.prompt.split("\n").at(-1) ?? "");
  assert.ok(request && typeof request === "object" && "replan" in request);
  assert.deepEqual(request.replan, { previousPlan: first.plan.accepted, feedback });
  assert.equal(run.provider.arrivals.length, 4);
  const approved = await run.resume(runId, `approve:${revised.pending.token}`).done;
  const accepted = reportOf(approved.stdout);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.acceptance?.planDigest, revised.pending.planDigest);
  assert.equal(accepted.implementations.length, 1);
  assert.equal(accepted.traversals.run.used, 1);
  assert.equal(run.provider.arrivals.length, 8);
});
