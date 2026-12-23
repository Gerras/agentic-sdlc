import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { git } from "../v2/candidate.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { type RunState, readTransactionalRun, writeRun } from "../v2/workflow-state.js";
import { pilotFixture, reportPilot } from "./fixtures/pi-live-pilot.js";
import { reportOf } from "./fixtures/pi-recovery.js";

/** Replaces only a test fixture's native route admission to exercise stale-route recovery. */
async function alterRoute(directory: string, effort: string) {
  const storage = await openRunStorage(join(directory, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    await root.commit(async (tx) => {
      const state = await readTransactionalRun(tx, root.id);
      assert.ok(state.admission.pilot);
      // Simulates an earlier effort in the native document; production cannot create it.
      const changed = {
        ...state,
        admission: {
          ...state.admission,
          pilot: { ...state.admission.pilot, route: { ...state.admission.pilot.route, effort } },
        },
      } as unknown as RunState;
      await writeRun(tx, root.id, changed);
    }, ctx);
  } finally {
    await harness.close(ctx);
  }
}

test("explicit subscription pilot delivers one mapped synthetic file through real Pi tools and independent review", async (context) => {
  const run = await pilotFixture(context);
  writeFileSync(join(run.project, "unrelated.txt"), "operator untracked");
  const result = await run.start().done;
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const report = reportPilot(result.stdout);
  assert.equal(report.status, "accepted");
  assert.equal(report.task, "1.1");
  assert.equal(report.base, run.base);
  assert.equal(report.pilot?.supervisor.revision, run.base);
  assert.equal(report.pilot?.route.effort, "medium");
  assert.equal(report.repairs, 0);
  assert.deepEqual(report.plan?.writeScope, ["v2/cli.ts"]);
  assert.equal(report.plan?.receipt.thinking, "medium");
  const attempt = report.attempts[0];
  assert.ok(attempt);
  assert.equal(attempt.implementation.thinking, "medium");
  assert.equal(attempt.review?.decision, "approved");
  assert.deepEqual(attempt.review?.receipt.tools, ["read"]);
  assert.equal(attempt.review?.receipt.initialMessages, 0);
  assert.equal(attempt.checks[0]?.passed, true);
  assert.equal(attempt.checks[0]?.digest, attempt.candidate.digest);
  assert.equal(report.acceptance?.patchDigest, attempt.candidate.patchDigest);
  assert.equal(report.budget.settled, 7);
  assert.equal(report.budget.observedResponses, 7);
  assert.deepEqual(
    report.budget.reservations.map((item) => item.sendId),
    run.arrivals.map((entry) => entry.sendId),
  );
  assert.equal(new Set(report.budget.reservations.map((item) => item.sendId)).size, 7);
  assert.equal(run.arrivals.length, 7);
  assert.deepEqual(readFileSync(join(run.project, "v2", "cli.ts")), run.original);
  assert.equal(readFileSync(join(run.project, "unrelated.txt"), "utf8"), "operator untracked");
  const privateReport = reportOf(
    readFileSync(join(run.state, report.runId, "report.json"), "utf8"),
  );
  assert.ok(privateReport.attempts[0]);
  assert.equal(
    git(privateReport.attempts[0].root, "diff", "--cached", "--name-only", "-z", run.base),
    "v2/cli.ts\0",
  );
  assert.ok(!result.stdout.includes(run.supervisor) && !result.stdout.includes(run.project));
  assert.ok(!result.stdout.includes('"prompt"') && !result.stdout.includes('"response"'));
  const resumed = await run.resume(report.runId).done;
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.deepEqual(reportPilot(resumed.stdout), report);
  assert.equal(run.arrivals.length, 7);
});

test("subscription repair needs private current approval and the admitted supervisor and route", async (context) => {
  const run = await pilotFixture(context, true, undefined, true);
  const first = await run.start().done;
  assert.equal(first.code, 1, first.stderr + first.stdout);
  const parked = reportPilot(first.stdout);
  assert.equal(parked.status, "waiting");
  assert.equal(parked.repairs, 1);
  assert.ok(parked.pending);
  assert.equal("token" in parked.pending, false);
  const directory = join(run.state, parked.runId);
  const privateReport = reportOf(readFileSync(join(directory, "report.json"), "utf8"));
  const token = privateReport.pending?.token;
  assert.ok(token);
  assert.ok(!first.stdout.includes(token));
  assert.ok(!first.stderr.includes(token));
  assert.match(first.stderr, /Provisional implementer tool edit: completed v2\/cli\.ts/u);
  assert.match(first.stderr, /Provisional implementer tool write: denied or failed/u);
  assert.match(first.stderr, /Provisional reviewer tool read: completed v2\/cli\.ts/u);
  assert.match(first.stderr, /Review finding: Approve one pending repair/u);
  assert.match(first.stderr, /Repair approval pending/u);
  assert.doesNotMatch(
    first.stderr,
    /v2\/unknown\.ts|repair-approval-help\.test\.mjs|synthetic-refresh|Remove the synthetic review marker/u,
  );
  assert.ok(!first.stderr.includes(run.project) && !first.stderr.includes(run.supervisor));
  assert.equal(run.arrivals.length, 7);
  const ordinary = await run.launch(["--resume", parked.runId, "--decision", token]).done;
  assert.equal(ordinary.code, 1);
  assert.match(ordinary.stderr, /Explicit delivery route does not match/u);
  const noDecision = await run.resume(parked.runId).done;
  assert.deepEqual(reportPilot(noDecision.stdout), parked);
  assert.equal(run.arrivals.length, 7);
  const compiled = join(run.supervisor, "dist", "v2", "cli.js");
  const bytes = readFileSync(compiled);
  writeFileSync(compiled, Buffer.concat([bytes, Buffer.from("\n// synthetic drift\n")]));
  const drift = await run.resume(parked.runId, token).done;
  assert.equal(drift.code, 1);
  assert.match(drift.stderr, /Admitted subscription supervisor or route changed/u);
  writeFileSync(compiled, bytes);
  git(
    run.supervisor,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "changed fixture supervisor revision",
  );
  const revisionDrift = await run.resume(parked.runId, token).done;
  assert.equal(revisionDrift.code, 1);
  assert.match(revisionDrift.stderr, /Admitted subscription supervisor or route changed/u);
  git(run.supervisor, "checkout", "--detach", run.base);
  await alterRoute(directory, "low");
  const wrongRoute = await run.resume(parked.runId, token).done;
  assert.equal(wrongRoute.code, 1);
  assert.match(wrongRoute.stderr, /Admitted subscription supervisor or route changed/u);
  await alterRoute(directory, "medium");
  assert.equal(run.arrivals.length, 7);
  const repaired = await run.resume(parked.runId, token).done;
  assert.equal(repaired.code, 0, repaired.stderr + repaired.stdout);
  const report = reportPilot(repaired.stdout);
  assert.equal(report.status, "accepted");
  assert.equal(report.runId, parked.runId);
  assert.equal(report.repairs, 1);
  assert.equal(report.attempts.length, 2);
  assert.equal(report.attempts[0]?.review?.decision, "changes_requested");
  assert.equal(report.attempts[1]?.review?.decision, "approved");
  assert.notEqual(report.attempts[0]?.candidate.digest, report.attempts[1]?.candidate.digest);
  assert.equal(report.budget.settled, 12);
  assert.equal(run.arrivals.length, 12);
  assert.equal(report.budget.remaining, 2);
  assert.match(repaired.stderr, /Review B: approved/u);
  assert.match(repaired.stderr, /accepted, awaiting developer review/u);
  assert.ok(!repaired.stderr.includes(token));
  const replay = await run.resume(parked.runId).done;
  assert.deepEqual(reportPilot(replay.stdout), report);
  assert.equal(run.arrivals.length, 12);
});

test("swapped pilot base and extra task cannot dispatch a subscription role", async (context) => {
  const run = await pilotFixture(context);
  writeFileSync(
    join(run.project, "openspec", "changes", "add-repair-approval-help", "tasks.md"),
    "- [ ] 2.1 unapproved task\n",
  );
  git(run.project, "add", "openspec/changes/add-repair-approval-help/tasks.md");
  git(
    run.project,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "unapproved fixture task",
  );
  const swapped = git(run.project, "rev-parse", "HEAD").trim();
  const args = run.args.map((arg) => (arg === run.base ? swapped : arg));
  const result = await run.launch(args).done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Subscription delivery requires the approved pilot/u);
  assert.equal(run.arrivals.length, 0);
  writeFileSync(
    join(run.supervisor, "openspec", "changes", "add-repair-approval-help", "tasks.md"),
    "- [ ] 2.1 unapproved task\n",
  );
  git(run.supervisor, "add", "openspec/changes/add-repair-approval-help/tasks.md");
  git(
    run.supervisor,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "unapproved supervisor task",
  );
  const changedApproval = await run.launch(args).done;
  assert.equal(changedApproval.code, 1);
  assert.match(changedApproval.stderr, /Subscription pilot approval material changed/u);
  assert.equal(run.arrivals.length, 0);
});
