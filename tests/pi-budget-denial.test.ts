import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertCounted, budgetProject } from "./fixtures/pi-budget.js";
import { editCount, event, reportOf } from "./fixtures/pi-recovery.js";
import { object } from "./fixtures/pi-script-input.js";

test("a failed Plan at an exactly spent ceiling preserves the native fault rather than inventing a denial", async (context) => {
  const run = await budgetProject(context, { mode: "missing-plan" });
  const initial = run.start(2);
  const { runId } = await event(initial.admitted);
  const stopped = await initial.done;
  assert.equal(stopped.code, 1);
  assert.match(stopped.stderr, /Missing Plan binding/u);
  const path = join(run.target.state, runId, "report.json");
  const report = reportOf(readFileSync(path, "utf8"));
  assert.equal(report.status, "unverified");
  assert.equal(report.budget.remaining, 0);
  assert.equal(report.budget.held, 0);
  assert.equal(report.budgetBlocker, undefined);
  assert.match(report.fault ?? "", /Missing Plan binding/u);
  assertCounted(report, run.provider.sendIds);
  assert.equal(run.provider.requests.length, 2);
  const resumed = await run.resume(runId).done;
  assert.equal(resumed.code, 1);
  assert.match(resumed.stderr, /Missing Plan binding/u);
  assert.deepEqual(reportOf(readFileSync(path, "utf8")), report);
  assert.equal(run.provider.requests.length, 2);
});

test("route drift with a held send and spare capacity preserves the native route fault", async (context) => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const run = await budgetProject(context, {
    alternate: true,
    hook: async () => {
      reached.resolve();
      await release.promise;
    },
  });
  context.after(() => release.resolve());
  const initial = run.start(7, true);
  const { runId } = await event(initial.admitted);
  await event(reached.promise);
  initial.close();
  const stopped = await event(initial.done);
  assert.match(stopped.stderr, /Durable graceful close completed/u);
  release.resolve();
  assert.ok(run.alternate);
  const profilePath = join(run.target.profile, "models.json");
  const config = object(JSON.parse(readFileSync(profilePath, "utf8")));
  const providers = object(config.providers);
  const qualification = object(providers.qualification);
  qualification.baseUrl = run.alternate.url;
  writeFileSync(profilePath, JSON.stringify(config));
  const first = await run.resume(runId).done;
  assert.equal(first.code, 1);
  assert.match(first.stderr, /Pi inference route differs from admission/u);
  const path = join(run.target.state, runId, "report.json");
  const report = reportOf(readFileSync(path, "utf8"));
  assert.equal(report.status, "unverified");
  assert.equal(report.budget.remaining, 6);
  assert.equal(report.budget.held, 1);
  assert.equal(report.budgetBlocker, undefined);
  assert.match(report.fault ?? "", /Pi inference route differs from admission/u);
  assertCounted(report, run.provider.sendIds);
  const second = await run.resume(runId).done;
  assert.equal(second.code, 1);
  assert.deepEqual(reportOf(readFileSync(path, "utf8")), report);
  assert.equal(run.provider.requests.length, 1);
  assert.equal(run.alternate.requests.length, 0);
});

for (const limit of [7, 8] as const) {
  test(`native denied role at maximum ${limit} preserves the correct Repair terminal state and cause`, async (context) => {
    const run = await budgetProject(context, { mode: "durable-repair" });
    const first = await run.start(limit).done;
    assert.equal(first.code, 1, first.stderr);
    const report = reportOf(first.stdout);
    assert.equal(report.status, "budget_blocked");
    assert.equal(report.budget.settled, limit);
    assert.equal(report.budget.remaining, 0);
    assert.equal(report.budget.held, 0);
    assert.equal(report.repairs, 1);
    assert.equal(report.executions[0]?.status, limit === 7 ? "failed" : "completed");
    assert.equal(report.attempts.length, limit === 7 ? 1 : 2);
    assert.equal(report.pending, undefined);
    assert.match(report.fault ?? "", /"inferenceDenial":"exhausted"/u);
    assert.match(report.budgetBlocker ?? "", /exhausted/u);
    const execution = report.executions[0];
    assert.ok(execution);
    assert.equal(editCount(execution.root), 1);
    assertCounted(report, run.provider.sendIds);
    const resumed = await run.resume(report.runId).done;
    assert.equal(resumed.code, 1, resumed.stderr);
    assert.deepEqual(reportOf(resumed.stdout), report);
    assert.equal(run.provider.requests.length, limit);
  });
}

test("an old held Plan send does not misclassify an unrelated exactly-spent Plan validation failure", async (context) => {
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let first = true;
  const run = await budgetProject(context, {
    mode: "missing-plan",
    hook: async () => {
      if (first) {
        first = false;
        received.resolve();
        await release.promise;
      }
    },
  });
  context.after(() => release.resolve());
  const initial = run.start(3, true);
  const { runId } = await event(initial.admitted);
  await event(received.promise);
  initial.close();
  assert.match((await event(initial.done)).stderr, /Durable graceful close completed/u);
  release.resolve();
  const path = join(run.target.state, runId, "report.json");
  const failure = await run.resume(runId).done;
  assert.equal(failure.code, 1);
  assert.match(failure.stderr, /Missing Plan binding/u);
  const report = reportOf(readFileSync(path, "utf8"));
  assert.equal(report.status, "unverified");
  assert.equal(report.budgetBlocker, undefined);
  assert.equal(report.budget.remaining, 0);
  assert.equal(report.budget.held, 1);
  assert.equal(report.budget.settled, 2);
  assertCounted(report, run.provider.sendIds);
  for (let i = 0; i < 2; i += 1) {
    const replay = await run.resume(runId).done;
    assert.equal(replay.code, 1);
    assert.match(replay.stderr, /Missing Plan binding/u);
    assert.deepEqual(reportOf(readFileSync(path, "utf8")), report);
  }
  assert.equal(run.provider.arrivals.length, 3);
});

test("a failed final retry retains the exact unresolved send even without another reservation denial", async (context) => {
  let first = true;
  const run = await budgetProject(context, {
    hook: () => {
      if (first) {
        first = false;
        return { status: 429, headers: { "Retry-After": "0" } };
      }
      return { status: 307, headers: { Location: "/v1/redirect-target" } };
    },
  });
  const result = await run.start(2).done;
  assert.equal(result.code, 1, result.stderr);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "budget_blocked");
  assert.equal(report.budget.settled, 1);
  assert.equal(report.budget.held, 1);
  const hold = report.budget.reservations[1];
  assert.ok(hold);
  assert.match(report.fault ?? "", /unresolvedSendId/u);
  assert.ok(report.fault?.includes(hold.sendId));
  assert.doesNotMatch(report.fault ?? "", /inferenceDenial/u);
  assertCounted(report, run.provider.sendIds);
  assert.equal(run.provider.arrivals.length, 2);
  for (let i = 0; i < 2; i += 1) {
    const resumed = await run.resume(report.runId).done;
    assert.equal(resumed.code, 1);
    assert.deepEqual(reportOf(resumed.stdout), report);
  }
  assert.equal(run.provider.arrivals.length, 2);
});
