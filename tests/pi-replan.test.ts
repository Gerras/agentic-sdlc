import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { digest } from "../v2/candidate.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { readTransactionalRun, writeRun } from "../v2/workflow-state.js";
import { change } from "./fixtures/pi-project.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("a committed replan survives both interruption boundaries and only proposes a revision", async (t) => {
  const run = await recoveryProject(t, "new-finding", undefined, {
    preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
    env: { PI_TEST_KILL_AT: "Replan committed" },
  });
  const args = [
    "--project",
    run.target.project,
    "--change",
    change,
    "--revision",
    run.target.base,
    "--request-key",
    "replan",
    "--max-submissions",
    "12",
    "--await-exhaustion-decision",
  ];
  const start = [...args, "--max-traversals", "2"];
  const parked = reportOf((await run.launch(start).done).stdout);
  const { runId, pending } = parked;
  const b = parked.attempts[1];
  assert.ok(pending?.kind === "review-exhausted" && b?.review?.result && parked.plan);
  assert.equal(pending.version, 1);
  assert.equal(pending.invocationId, b.review.receipt.invocationId);
  assert.equal(pending.runId, runId);
  assert.deepEqual(pending.scope, parked.plan.accepted.writeScope);
  assert.deepEqual(pending.choices, ["stop", "replan"]);
  assert.equal(parked.traversals.run.remaining, 1);
  assert.equal(parked.traversals.replan?.remaining, 1);
  assert.equal(run.provider.arrivals.length, 10);
  assert.match((await run.launch(args).done).stderr, /Conflicting start request key/u);
  const choice = `replan:${pending.token}`;
  const feedback = "Recheck stored zero before proposing a fix.";
  const response = ["--resume", runId, "--decision", choice, "--feedback", feedback];
  const signal = await run.launch(response).done;
  assert.match(signal.stderr, /Decision signal committed/u);
  const conflict = await run.resume(runId, `stop:${pending.token}`).done;
  assert.match(conflict.stderr, /Conflicting Review decision/u);
  const changed = await run.launch([...response.slice(0, -1), "Different text"]).done;
  assert.match(changed.stderr, /Conflicting Review decision/u);
  assert.deepEqual(reportOf((await run.launch(start).done).stdout).pending, pending);
  assert.equal(run.provider.arrivals.length, 10);

  const charged = await run.resume(runId).done;
  assert.match(charged.stderr, /Replan committed PID \d+/u);
  const saved = reportOf((await run.launch(start).done).stdout);
  assert.equal(saved.pending, undefined);
  assert.deepEqual(saved.decisions, [{ ...pending, action: "replan", feedback }]);
  assert.equal(saved.repairs, 1);
  assert.deepEqual(saved.traversals.run, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(saved.traversals.replan, { limit: 1, used: 1, remaining: 0 });
  assert.deepEqual(saved.budget, parked.budget);
  assert.ok(saved.replan?.invocationId);
  assert.equal(saved.replan.proposal, undefined);
  assert.equal((await run.launch(response).done).code, 1);
  assert.equal(run.provider.arrivals.length, 10);

  const final = await run.resume(runId).done;
  const report = reportOf(final.stdout);
  const proposal = report.replan?.proposal;
  assert.ok(proposal);
  assert.equal(report.status, "unverified");
  assert.equal(report.acceptance, undefined);
  assert.match(report.reviewHandoff?.reason ?? "", /Replan proposed/u);
  assert.notEqual(proposal.receipt.sessionId, parked.plan.receipt.sessionId);
  assert.equal(proposal.receipt.initialMessages, 0);
  assert.equal(proposal.receipt.worker.root, b.root);
  assert.deepEqual(proposal.receipt.tools, ["read"]);
  assert.ok(proposal.receipt.toolEvents.some((tool) => tool.name === "read" && !tool.error));
  assert.equal(proposal.receipt.invocationId, saved.replan.invocationId);
  assert.notDeepEqual(proposal.accepted.steps, parked.plan.accepted.steps);
  assert.deepEqual(proposal.accepted.writeScope, parked.plan.accepted.writeScope);
  assert.deepEqual(proposal.accepted.checks, parked.plan.accepted.checks);
  assert.deepEqual(proposal.accepted.scenarios, parked.plan.accepted.scenarios);
  const request = JSON.parse(proposal.receipt.prompt.split("\n").at(-1) ?? "");
  assert.deepEqual(request.replan.previousPlan, parked.plan.accepted);
  assert.deepEqual(request.replan.repairCause, parked.repairCause);
  assert.equal(request.replan.feedback, feedback);
  assert.deepEqual(request.replan.review, b.review.result);
  assert.deepEqual(request.replan.candidate, b.candidate);
  assert.deepEqual(
    request.replan.checks.map((check: { binding: unknown }) => check.binding),
    b.checks.map((check) => check.binding),
  );
  assert.deepEqual(report.plan, parked.plan);
  assert.deepEqual(report.attempts, parked.attempts);
  assert.equal(digest(b.root), b.candidate.digest);
  assert.deepEqual(report.decisions, saved.decisions);
  assert.deepEqual(report.traversals, saved.traversals);
  assert.equal(report.budget.remaining, 0);
  assert.deepEqual(report.budget.reservations.slice(0, 10), parked.budget.reservations);
  assert.equal(run.provider.arrivals.length, 12);
  const bytes = readFileSync(join(run.target.state, runId, "report.json"));
  assert.equal((await run.resume(runId).done).stdout, final.stdout);
  assert.equal((await run.launch(response).done).stdout, final.stdout);
  assert.deepEqual(readFileSync(report.reportPath), bytes);
  assert.equal(run.provider.arrivals.length, 12);
});

test("a held replan stays charged and a stale invocation cannot detach its reservation", async (t) => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const run = await recoveryProject(t, "repair-reject", async (body) => {
    if (body.includes("Propose revised steps")) {
      reached.resolve();
      await release.promise;
    }
  });
  t.after(() => release.resolve());
  const args = [
    "--project",
    run.target.project,
    "--change",
    change,
    "--revision",
    run.target.base,
    "--request-key",
    "held",
    "--max-submissions",
    "14",
    "--await-exhaustion-decision",
    "--max-traversals",
    "2",
  ];
  const parked = reportOf((await run.launch(args).done).stdout);
  const { runId, pending } = parked;
  assert.ok(pending?.kind === "review-exhausted");
  const sending = run.launch([
    "--resume",
    runId,
    "--decision",
    `replan:${pending.token}`,
    "--close-on-input",
  ]);
  await event(reached.promise);
  sending.close();
  assert.match((await event(sending.done)).stderr, /Durable graceful close completed/u);
  release.resolve();
  const held = reportOf((await run.launch(args).done).stdout);
  assert.equal(held.budget.held, 1);
  assert.equal(held.budget.remaining, 3);
  assert.equal(held.budget.reservations.at(-1)?.invocationId, held.replan?.invocationId);
  assert.equal(held.traversals.run.remaining, 0);
  assert.equal(run.provider.arrivals.length, 11);
  const storage = await openRunStorage(join(run.target.state, runId, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    await root.commit(async (tx) => {
      const state = await readTransactionalRun(tx, root.id);
      assert.ok(state.replan);
      state.replan.invocationId = "stale";
      await writeRun(tx, root.id, state);
    }, ctx);
  } finally {
    await harness.close(ctx);
  }
  const stopped = await run.resume(runId).done;
  assert.equal(stopped.code, 1);
  assert.match(stopped.stderr, /Missing or stale replan authorization/u);
  const final = reportOf(readFileSync(held.reportPath, "utf8"));
  assert.equal(final.status, "unverified");
  assert.equal(final.replan?.proposal, undefined);
  assert.deepEqual(final.budget, held.budget);
  assert.deepEqual(final.attempts, parked.attempts);
  assert.equal((await run.resume(runId).done).code, 1);
  assert.equal(run.provider.arrivals.length, 11);
});

test("a larger traversal allowance requires an explicit local gate on the original start", async (t) => {
  const run = await recoveryProject(t);
  const args = ["--project", run.target.project, "--change", change];
  for (const options of [
    [...args, "--max-traversals", "2"],
    [...args, "--await-exhaustion-decision", "--max-traversals", "3"],
    ["--resume", "unknown", "--max-traversals", "2"],
    ["--subscription-delivery", "--max-traversals", "2"],
  ]) {
    const invalid = await run.launch(options).done;
    assert.equal(invalid.code, 1);
    assert.match(
      invalid.stderr,
      /Invalid admitted traversal limits|require a local delivery start/u,
    );
  }
  assert.equal(run.provider.arrivals.length, 0);
});

test("a replan request at the inference ceiling records the refusal without charging the loop", async (t) => {
  const run = await recoveryProject(t, "repair-reject");
  const parked = reportOf(
    (
      await run.launch([
        "--project",
        run.target.project,
        "--change",
        change,
        "--revision",
        run.target.base,
        "--await-exhaustion-decision",
        "--max-traversals",
        "2",
        "--max-submissions",
        "10",
      ]).done
    ).stdout,
  );
  assert.ok(parked.pending);
  const result = await run.resume(parked.runId, `replan:${parked.pending.token}`).done;
  const stopped = reportOf(result.stdout);
  assert.equal(stopped.status, "unverified");
  assert.match(stopped.reviewHandoff?.reason ?? "", /inference submission limit spent/u);
  assert.equal(stopped.replan, undefined);
  assert.equal(stopped.pending, undefined);
  assert.deepEqual(stopped.traversals, parked.traversals);
  assert.deepEqual(stopped.budget, parked.budget);
  assert.equal(run.provider.arrivals.length, 10);
});
