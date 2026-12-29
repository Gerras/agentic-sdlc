import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { alterEvidence } from "./fixtures/pi-evidence.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("an unbound task graph cannot silently become a steps-only Plan or revision", async (t) => {
  for (const mode of ["unapproved-tasks", "unapproved-revision"] as const) {
    const run = await recoveryProject(t, mode);
    const start = run.launch([
      "--project",
      run.target.project,
      "--change",
      change,
      ...(mode === "unapproved-revision" ? ["--await-plan-approval"] : []),
    ]);
    const initial = await start.done;
    const { runId } = await start.admitted;
    let result = initial;
    if (mode === "unapproved-revision") {
      const first = reportOf(initial.stdout);
      assert.ok(first.pending?.kind === "approve-plan");
      result = await run.resume(runId, `revise:${first.pending.token}`).done;
    }
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Unexpected Plan fields/u);
    const path = join(run.target.state, runId, "report.json");
    const bytes = readFileSync(path, "utf8");
    const report = reportOf(bytes);
    assert.equal(report.status, "unverified");
    assert.equal(report.pending, undefined);
    assert.deepEqual(report.implementations, []);
    assert.deepEqual(report.attempts, []);
    assert.equal((await run.resume(runId).done).code, 1);
    assert.equal(readFileSync(path, "utf8"), bytes);
    assert.equal(run.provider.arrivals.length, mode === "unapproved-tasks" ? 2 : 4);
  }
});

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

test("a charged Plan revision resumes once and cannot spend the sole traversal again", async (t) => {
  const run = await recoveryProject(t, "durable-repair", undefined, {
    preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
    env: { PI_TEST_KILL_AT: "Plan revision committed" },
  });
  const start = ["--project", run.target.project, "--change", change, "--await-plan-approval"];
  const first = reportOf((await run.launch(start).done).stdout);
  assert.ok(first.pending?.kind === "approve-plan");
  const { runId, pending } = first;
  const revise = `revise:${pending.token}`;
  const interrupted = await run.resume(runId, revise).done;
  assert.match(interrupted.stderr, /Plan revision committed/u);
  assert.equal(run.provider.arrivals.length, 2);
  const reopened = await run.resume(runId).done;
  const revised = reportOf(reopened.stdout);
  assert.ok(revised.pending?.kind === "approve-plan" && revised.plan);
  assert.equal(revised.traversals.replan?.used, 1);
  assert.equal(revised.traversals.run.remaining, 0);
  assert.equal(run.provider.arrivals.length, 4);
  assert.deepEqual(
    reportOf((await run.resume(runId, revise).done).stdout).pending,
    revised.pending,
  );
  assert.match(
    (await run.resume(runId, `approve:${pending.token}`).done).stderr,
    /Conflicting Plan decision/u,
  );
  assert.match(
    (await run.resume(runId, `revise:${revised.pending.token}`).done).stderr,
    /stale Plan decision/u,
  );
  assert.equal((await run.resume(runId).done).stdout, reopened.stdout);
  assert.equal(run.provider.arrivals.length, 4);
  const stopped = await run.resume(runId, `approve:${revised.pending.token}`).done;
  const report = reportOf(stopped.stdout);
  assert.equal(report.status, "unverified");
  assert.match(report.reason ?? "", /Run traversal limit reached/u);
  assert.equal(report.attempts[0]?.review?.result?.decision, "changes_requested");
  assert.equal(report.repairs, 0);
  assert.deepEqual(report.executions, []);
  assert.equal((await run.resume(runId).done).stdout, stopped.stdout);
  assert.equal(run.provider.arrivals.length, 8);
});

test("a second traversal allows Repair but cannot reset the spent revision", async (t) => {
  const run = await recoveryProject(t, "repair-reject");
  const start = [
    "--project",
    run.target.project,
    "--change",
    change,
    "--await-plan-approval",
    "--await-exhaustion-decision",
    "--max-traversals",
    "2",
  ];
  const first = reportOf((await run.launch(start).done).stdout);
  assert.ok(first.pending?.kind === "approve-plan");
  const { runId } = first;
  const revised = reportOf((await run.resume(runId, `revise:${first.pending.token}`).done).stdout);
  assert.ok(revised.pending?.kind === "approve-plan");
  const result = await run.resume(runId, `approve:${revised.pending.token}`).done;
  const report = reportOf(result.stdout);
  assert.equal(report.status, "unverified");
  assert.equal(report.attempts.length, 2);
  assert.equal(report.attempts[1]?.review?.result?.decision, "changes_requested");
  assert.equal(report.repairs, 1);
  assert.equal(report.traversals.run.used, 2);
  assert.equal(report.traversals.replan?.used, 1);
  assert.equal(report.pending, undefined);
  assert.deepEqual(report.replan?.previousPlan, first.plan);
  assert.deepEqual(report.plan, revised.plan);
  assert.equal((await run.resume(runId).done).stdout, result.stdout);
  assert.equal(run.provider.arrivals.length, 12);
});
