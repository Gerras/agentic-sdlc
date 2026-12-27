import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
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
  assert.equal(pending.taskId, parked.workflowTask);
  const b = parked.attempts[1];
  assert.ok(b?.review?.result?.decision === "changes_requested");
  assert.equal(pending.cause.digest, b.review.result.digest);
  assert.equal(pending.candidateDigest, b.candidate.digest);
  assert.match(summary.nextAction, /--decision stop:/u);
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
  for (const wrong of [pending.token, "stop:stale", `replan:${pending.token}`]) {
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
  assert.equal((await run.resume(runId, stop).done).code, 1);
  assert.equal((await run.resume(runId).done).stdout, stopped.stdout);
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
