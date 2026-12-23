import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pilotFixture, reportPilot } from "./fixtures/pi-live-pilot.js";
import { reportOf } from "./fixtures/pi-recovery.js";

test("subscription delivery disabled at Plan pauses the original native task until explicit reauthentication", async (context) => {
  const run = await pilotFixture(context);
  const args = [...run.args, "--request-key", "auth-wait"];
  run.credentials("absent");
  const blocked = await run.launch(args).done;
  assert.equal(blocked.code, 1, blocked.stderr + blocked.stdout);
  const report = reportPilot(blocked.stdout);
  assert.equal(report.status, "waiting");
  assert.equal(report.authPending?.phase, "plan");
  assert.equal(report.authPending?.blocker, "subscription_disabled");
  assert.match(report.authPending?.action ?? "", /explicitly resume/u);
  assert.equal(report.plan, undefined);
  assert.equal(report.budget.remaining, 14);
  assert.equal(run.arrivals.length, 0);
  assert.ok(!("token" in (report.authPending ?? {})));
  const original = readFileSync(join(run.state, report.runId, "report.json"));
  run.credentials("expired");
  const retained = reportPilot((await run.launch(args).done).stdout);
  assert.deepEqual(retained.authPending, report.authPending);
  assert.deepEqual(retained.budget, report.budget);
  assert.equal(retained.resumeRequired, true);
  assert.equal(run.arrivals.length, 0);
  assert.deepEqual(readFileSync(join(run.state, report.runId, "report.json")), original);
  const history = await run.launch([
    "--history",
    "--subscription-delivery",
    "--project",
    run.project,
    "--change",
    "add-repair-approval-help",
  ]).done;
  assert.equal(history.code, 0, history.stderr);
  assert.ok(!history.stdout.includes(run.state) && !history.stdout.includes("token"));
  assert.equal(JSON.parse(history.stdout).latest, report.runId);
  assert.equal(run.arrivals.length, 0);
  run.credentials("absent");
  const again = await run.resume(report.runId).done;
  assert.equal(again.code, 1, again.stderr);
  assert.deepEqual(reportPilot(again.stdout), report);
  assert.equal(run.arrivals.length, 0);
  run.credentials("oauth");
  const resumed = await run.resume(report.runId).done;
  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
  assert.equal(reportPilot(resumed.stdout).runId, report.runId);
  assert.equal(reportPilot(resumed.stdout).status, "accepted");
  assert.equal(run.arrivals.length, 7);
});

for (const stop of [
  { phase: "implement", posts: 2 },
  { phase: "review-a", posts: 5 },
] as const) {
  test(`native failed refresh after committed ${stop.posts} submissions pauses ${stop.phase} and reuses prior evidence`, async (context) => {
    const run = await pilotFixture(context, false, stop.posts);
    const blocked = await run.start().done;
    assert.equal(blocked.code, 1, blocked.stderr + blocked.stdout);
    const report = reportPilot(blocked.stdout);
    assert.equal(report.status, "waiting");
    assert.equal(report.authPending?.phase, stop.phase);
    assert.equal(report.authPending?.blocker, "subscription_reauthentication_required");
    assert.equal(report.budget.settled, stop.posts);
    assert.equal(report.budget.remaining, 14 - stop.posts);
    assert.equal(run.arrivals.length, stop.posts + 1);
    assert.equal(run.arrivals.at(-1)?.path, "/oauth/token");
    const committed = report.budget.reservations;
    assert.ok(report.plan);
    const checkBefore = report.attempts[0]?.checks[0];
    if (stop.phase === "review-a") {
      assert.ok(checkBefore?.passed);
    }
    run.credentials("oauth");
    const resumed = await run.resume(report.runId).done;
    assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
    const accepted = reportPilot(resumed.stdout);
    assert.equal(accepted.runId, report.runId);
    assert.equal(accepted.status, "accepted");
    assert.equal(accepted.plan?.digest, report.plan.digest);
    assert.equal(accepted.plan?.receipt.sessionId, report.plan.receipt.sessionId);
    assert.deepEqual(accepted.budget.reservations.slice(0, stop.posts), committed);
    if (checkBefore) {
      assert.deepEqual(accepted.attempts[0]?.checks[0], checkBefore);
    }
    assert.equal(accepted.budget.settled, 7);
    assert.equal(run.arrivals.filter((item) => item.path === "/oauth/token").length, 1);
    assert.equal(
      run.arrivals.filter((item) => item.path === "/backend-api/codex/responses").length,
      7,
    );
  });
}

test("Repair authentication waits before the effect memo and cannot consume the original approval again", async (context) => {
  const run = await pilotFixture(context, true, 7);
  const first = await run.start().done;
  assert.equal(first.code, 1, first.stderr + first.stdout);
  assert.ok(first.stdout, first.stderr);
  const parked = reportPilot(first.stdout);
  assert.equal(parked.pending?.kind, "approve-repair");
  const path = join(run.state, parked.runId, "report.json");
  const token = reportOf(readFileSync(path, "utf8")).pending?.token;
  assert.ok(token);
  const approved = await run.resume(parked.runId, token).done;
  assert.equal(approved.code, 1, approved.stderr + approved.stdout);
  const waiting = reportPilot(approved.stdout);
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.pending, undefined);
  assert.equal(waiting.authPending?.phase, "effect");
  assert.equal(waiting.authPending?.blocker, "subscription_reauthentication_required");
  assert.equal(waiting.budget.settled, 7);
  assert.equal(run.arrivals.length, 8);
  const raw = reportOf(readFileSync(path, "utf8"));
  assert.equal(raw.executions.length, 1);
  assert.equal(raw.executions[0]?.effectStarted, undefined);
  assert.equal(raw.executions[0]?.generation, 1);
  const repeated = await run.resume(parked.runId, token).done;
  assert.equal(repeated.code, 1);
  assert.match(repeated.stderr, /Incompatible subscription authentication wake/u);
  assert.equal(run.arrivals.length, 8);
  run.credentials("oauth");
  const resumed = await run.resume(parked.runId).done;
  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
  const accepted = reportPilot(resumed.stdout);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.repairs, 1);
  assert.equal(accepted.budget.settled, 12);
  assert.equal(run.arrivals.length, 13);
  const final = reportOf(readFileSync(path, "utf8"));
  assert.equal(final.executions.length, 1);
  assert.equal(final.executions[0]?.generation, 1);
  assert.equal(final.executions[0]?.invocationId, raw.executions[0]?.invocationId);
  assert.equal(final.decisions.length, 1);
});
