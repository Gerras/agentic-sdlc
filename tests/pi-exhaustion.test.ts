import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openRunStorage } from "../v2/durable-storage.js";
import { pilotReport } from "../v2/pilot-report.js";
import { interactiveReport } from "../v2/progress-view.js";
import { reviewHandoff } from "../v2/repeated-failure.js";
import { readRun } from "../v2/workflow-state.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("a scoped Stop resolves Review B at the submission ceiling without spending again", async (t) => {
  const run = await recoveryProject(t, "new-finding", undefined, {
    preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
    env: { PI_TEST_STDOUT_TTY: "1" },
  });
  const args = [
    "--project",
    run.target.project,
    "--change",
    change,
    "--revision",
    run.target.base,
    "--request-key",
    "review-b",
    "--max-submissions",
    "10",
  ];
  const start = [...args, "--await-exhaustion-decision"];
  const initial = await run.launch(start).done;
  assert.equal(initial.code, 1);
  const summary = JSON.parse(initial.stdout);
  const path = join(run.target.state, summary.report);
  const bytes = readFileSync(path, "utf8");
  const parked = reportOf(bytes);
  const { runId, pending } = parked;
  assert.equal(parked.status, "waiting");
  assert.equal(parked.budget.remaining, 0);
  assert.equal(parked.budgetBlocker, undefined);
  assert.equal(parked.repairs, 1);
  assert.equal(parked.reviewHandoff?.responsible, "developer");
  assert.ok(pending?.kind === "review-exhausted");
  assert.deepEqual(pending.choices, ["stop"]);
  assert.equal(pending.taskId, parked.workflowTask);
  const b = parked.attempts[1];
  assert.ok(b?.review?.result?.decision === "changes_requested");
  assert.equal(pending.cause.digest, b.review.result.digest);
  assert.equal(pending.candidateDigest, b.candidate.digest);
  assert.match(summary.nextAction, /--decision stop:/u);
  assert.match(initial.stderr, /Replan 0\/1 used, 1 left/u);
  assert.ok(!(initial.stdout + initial.stderr).includes(pending.token));
  assert.ok(!(initial.stdout + initial.stderr).includes(b.review.result.finding.observation));
  assert.equal(run.provider.arrivals.length, 10);

  assert.match((await run.launch(args).done).stderr, /Conflicting start request key/u);
  assert.equal((await run.launch(start).done).stdout, initial.stdout);
  assert.equal((await run.resume(runId).done).stdout, initial.stdout);
  const history = await run.launch([
    "--history",
    "--project",
    run.target.project,
    "--change",
    change,
  ]).done;
  const [entry] = JSON.parse(history.stdout).runs;
  assert.equal(entry.workflowStatus, "waiting");
  assert.equal(entry.taskStatus, "sleeping");
  assert.equal(entry.budgetBlocker, undefined);
  for (const wrong of [pending.token, "stop:stale", "replan:stale"]) {
    assert.equal((await run.resume(runId, wrong).done).code, 1);
    assert.equal(readFileSync(path, "utf8"), bytes);
  }
  const source = join(b.root, "src/quantity.mjs");
  const original = readFileSync(source);
  const stop = `stop:${pending.token}`;
  writeFileSync(source, "changed");
  assert.equal((await run.resume(runId, stop).done).code, 1);
  assert.equal(readFileSync(path, "utf8"), bytes);
  writeFileSync(source, original);
  assert.equal(run.provider.arrivals.length, 10);

  const stopped = await run.resume(runId, stop).done;
  const final = reportOf(readFileSync(path, "utf8"));
  assert.equal(final.status, "unverified");
  assert.equal(final.pending, undefined);
  assert.deepEqual(final.decisions, [{ ...pending, action: "stop" }]);
  assert.deepEqual(final.attempts, parked.attempts);
  assert.deepEqual(final.traversals, parked.traversals);
  assert.deepEqual(final.budget, parked.budget);
  assert.equal((await run.resume(runId, stop).done).stdout, stopped.stdout);
  assert.equal((await run.resume(runId).done).stdout, stopped.stdout);
  assert.equal(run.provider.arrivals.length, 10);
});

test("a Review B response preserves earlier Plan feedback and separate Repair consent", async (t) => {
  const run = await recoveryProject(t, "repair-reject");
  const start = await run.launch([
    "--project",
    run.target.project,
    "--change",
    change,
    "--await-plan-approval",
    "--await-repair-approval",
    "--await-exhaustion-decision",
    "--max-traversals",
    "2",
  ]).done;
  const first = reportOf(start.stdout);
  const { runId } = first;
  assert.ok(first.pending?.kind === "approve-plan");
  const plan = [
    "--resume",
    runId,
    "--decision",
    `approve:${first.pending.token}`,
    "--feedback",
    "Keep zero.",
  ];
  const repair = reportOf((await run.launch(plan).done).stdout);
  assert.ok(repair.pending?.kind === "approve-repair");
  assert.equal(run.provider.arrivals.length, 6);
  const reviewed = await run.resume(runId, repair.pending.token).done;
  assert.ok(reviewed.stdout, reviewed.stderr);
  const parked = reportOf(reviewed.stdout);
  assert.ok(parked.pending?.kind === "review-exhausted");
  assert.equal(parked.pending.version, first.pending.version);
  assert.notEqual(parked.pending.token, first.pending.token);
  assert.equal(parked.pending.invocationId, parked.attempts[1]?.review?.receipt.invocationId);
  assert.equal(run.provider.arrivals.length, 10);
  assert.deepEqual(parked.decisions, [
    { ...first.pending, action: "approve", feedback: "Keep zero." },
    repair.pending,
  ]);
  const replay = reportOf((await run.launch(plan).done).stdout);
  assert.equal(replay.resumeRequired, true);
  assert.deepEqual(replay.pending, parked.pending);
  assert.deepEqual(replay.decisions, parked.decisions);
  assert.deepEqual(reportOf((await run.resume(runId).done).stdout).pending, parked.pending);
  const feedback = "Preserve the original check.";
  const stop = [
    "--resume",
    runId,
    "--decision",
    `stop:${parked.pending.token}`,
    "--feedback",
    feedback,
  ];
  const stopped = await run.launch(stop).done;
  const final = reportOf(stopped.stdout);
  assert.deepEqual(final.decisions, [
    ...parked.decisions,
    { ...parked.pending, action: "stop", feedback },
  ]);
  assert.deepEqual(final.attempts, parked.attempts);
  assert.equal(final.replan, undefined);
  assert.equal((await run.launch(stop).done).stdout, stopped.stdout);
  assert.equal(run.provider.arrivals.length, 10);
});

test("exhaustion policy cannot be added on resume or to the subscription route", async (t) => {
  const run = await recoveryProject(t);
  for (const route of [["--resume", "unknown"], ["--subscription-delivery"]]) {
    const result = await run.launch([...route, "--await-exhaustion-decision"]).done;
    assert.match(result.stderr, /require a local delivery start/u);
  }
  assert.equal(run.provider.arrivals.length, 0);
});

test("a remaining replan allowance cannot override a spent run traversal", async (t) => {
  const run = await recoveryProject(t, "repair-reject");
  const start = await run.launch([
    "--project",
    run.target.project,
    "--change",
    change,
    "--revision",
    run.target.base,
    "--await-exhaustion-decision",
    "--max-submissions",
    "14",
  ]).done;
  const parked = reportOf(start.stdout);
  const { runId, pending } = parked;
  assert.ok(pending?.kind === "review-exhausted");
  assert.equal(parked.budget.remaining, 4);
  const spent = { limit: 1, used: 1, remaining: 0 };
  assert.deepEqual(parked.traversals, {
    repair: spent,
    run: spent,
    replan: { limit: 1, used: 0, remaining: 1 },
  });
  const decision = `replan:${pending.token}`;
  const result = await run.resume(runId, decision).done;
  const stopped = reportOf(result.stdout);
  assert.equal(stopped.status, "unverified");
  assert.equal(stopped.pending, undefined);
  assert.deepEqual(stopped.decisions, [{ ...pending, action: "replan" }]);
  assert.match(stopped.reason ?? "", /Replan refused: run traversal limit spent/u);
  assert.equal(stopped.reviewHandoff?.reason, stopped.reason);
  const storage = await openRunStorage(join(run.target.state, runId, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    const state = await readRun(harness, root.id, ctx);
    state.reason = "PRIVATE_SENTINEL";
    const projection = { ...stopped, reason: state.reason, reviewHandoff: reviewHandoff(state) };
    assert.equal(projection.reviewHandoff?.reason, stopped.reason);
    assert.doesNotMatch(
      JSON.stringify([pilotReport(projection), interactiveReport(projection)]),
      /PRIVATE_SENTINEL/u,
    );
  } finally {
    await harness.close(ctx);
  }
  assert.deepEqual(stopped.traversals, parked.traversals);
  assert.deepEqual(stopped.budget, parked.budget);
  assert.deepEqual(stopped.plan, parked.plan);
  assert.deepEqual(stopped.attempts, parked.attempts);
  assert.equal(run.provider.arrivals.length, 10);
  assert.equal((await run.resume(runId, decision).done).code, 1);
  assert.equal((await run.resume(runId).done).stdout, result.stdout);
  assert.equal(run.provider.arrivals.length, 10);
});

test("a stale Review B cannot open an exhaustion decision", async (t) => {
  const run = await recoveryProject(t, "stale-review");
  const result = await run.launch([
    "--project",
    run.target.project,
    "--revision",
    run.target.base,
    "--change",
    change,
    "--await-exhaustion-decision",
  ]).done;
  const report = reportOf(result.stdout);
  assert.equal(report.status, "unverified");
  assert.equal(report.pending, undefined);
  assert.equal(report.reviewHandoff, undefined);
  assert.equal(run.provider.arrivals.length, 10);
});
