import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isSubscriptionModel, requireProbePayload } from "../v2/subscription-policy.js";
import { event, recoveryProject } from "./fixtures/pi-recovery.js";
import { probeReport, subscriptionFixture, syntheticToken } from "./fixtures/pi-subscription.js";

test("subscription uses the pinned SDK OAuth route, no tools, one real SSE POST and observed usage", async (context) => {
  const run = await subscriptionFixture(context);
  const result = await run.start().done;
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const report = probeReport(result.stdout);
  assert.equal(report.status, "qualified");
  assert.equal(report.route.provider, "openai-codex");
  assert.equal(report.route.model, "gpt-6.2-sol");
  assert.equal(report.route.effort, "medium");
  assert.equal(report.route.authMode, "subscription-oauth");
  assert.equal(report.budget.maximumSubmissions, 1);
  assert.equal(report.budget.remaining, 0);
  assert.equal(report.budget.settled, 1);
  assert.equal(report.budget.held, 0);
  assert.equal(report.budget.observedResponses, 1);
  assert.deepEqual(report.budget.observedUsage, {
    input: 10,
    output: 3,
    cacheRead: 2,
    cacheWrite: 0,
    totalTokens: 15,
  });
  assert.equal(run.requests.length, 1);
  assert.equal(report.budget.reservations[0]?.sendId, run.requests[0]?.sendId);
  assert.ok(!result.stdout.includes(syntheticToken) && !result.stdout.includes(run.root));
  assert.deepEqual(
    JSON.parse(readFileSync(join(run.state, report.runId, "report.json"), "utf8")),
    report,
  );
  run.credentials("expired");
  writeFileSync(join(run.root, "changed-route"), "test");
  for (let i = 0; i < 2; i += 1) {
    const resumed: Awaited<ReturnType<typeof run.resume>["done"]> = await run.resume(report.runId)
      .done;
    assert.equal(resumed.code, 0, resumed.stderr);
    assert.deepEqual(probeReport(resumed.stdout), report);
  }
  assert.equal(run.requests.length, 1);
  const confused = await run.launch(["--resume", report.runId]).done;
  assert.equal(confused.code, 1);
  assert.match(confused.stderr, /Missing admitted Pi run/u);
  assert.equal(run.requests.length, 1);
});

for (const mode of ["missing-usage", "unfinished-terminal", "429", "421", "307", "404"] as const) {
  test(`subscription ${mode} cannot qualify or send again on two resumes`, async (context) => {
    const run = await subscriptionFixture(context, mode);
    const result = await run.start().done;
    assert.equal(result.code, 1, result.stderr);
    const report = probeReport(result.stdout);
    assert.notEqual(report.status, "qualified");
    assert.equal(run.requests.length, 1);
    assert.equal(report.budget.remaining, 0);
    assert.equal(report.budget.observedResponses, mode === "unfinished-terminal" ? 1 : 0);
    assert.equal(report.budget.reservations[0]?.sendId, run.requests[0]?.sendId);
    assert.equal(report.budget.held, mode === "307" ? 1 : 0);
    if (mode !== "307") {
      assert.equal(report.budget.settled, 1);
    }
    if (mode === "missing-usage") {
      assert.equal(report.reason, "observed_usage_missing");
    }
    run.credentials("expired");
    for (let i = 0; i < 2; i += 1) {
      const resumed: Awaited<ReturnType<typeof run.resume>["done"]> = await run.resume(report.runId)
        .done;
      assert.equal(resumed.code, 1, resumed.stderr);
      assert.deepEqual(probeReport(resumed.stdout), report);
    }
    assert.equal(run.requests.length, 1);
  });
}

for (const credential of ["absent", "api_key"] as const) {
  test(`subscription ${credential} is blocked with a native retry checkpoint and no billing fallback`, async (context) => {
    const run = await subscriptionFixture(context);
    run.credentials(credential);
    const result = await run.start().done;
    assert.equal(result.code, 1, result.stderr);
    const report = probeReport(result.stdout);
    assert.equal(report.status, "waiting");
    assert.equal(report.reason, "subscription_disabled");
    assert.equal(report.budget.remaining, 1);
    assert.equal(run.requests.length, 0);
    run.credentials("oauth");
    const resumed: Awaited<ReturnType<typeof run.resume>["done"]> = await run.resume(report.runId)
      .done;
    assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
    assert.equal(probeReport(resumed.stdout).runId, report.runId);
    assert.equal(probeReport(resumed.stdout).status, "qualified");
    assert.equal(run.requests.length, 1);
  });
}

for (const mode of ["refresh-failed", "refresh-redirect"] as const) {
  test(`native ${mode} leaves actionable checkpoint, no second network hop or inference`, async (context) => {
    const run = await subscriptionFixture(context, mode);
    run.credentials("expired");
    const result = await run.start().done;
    assert.equal(result.code, 1, result.stderr);
    const report = probeReport(result.stdout);
    assert.equal(report.status, "waiting");
    assert.equal(report.reason, "subscription_reauthentication_required");
    assert.equal(report.budget.remaining, 1);
    assert.deepEqual(
      run.requests.map((item) => item.path),
      ["/oauth/token"],
    );
    assert.ok(!result.stdout.includes("synthetic-refresh"));
    run.credentials("oauth");
    const resumed: Awaited<ReturnType<typeof run.resume>["done"]> = await run.resume(report.runId)
      .done;
    assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
    assert.equal(probeReport(resumed.stdout).status, "qualified");
    assert.deepEqual(
      run.requests.map((item) => item.path),
      ["/oauth/token", "/backend-api/codex/responses"],
    );
  });
}

for (const interruption of ["kill", "close"] as const) {
  test(`subscription ${interruption} after real request receipt holds the only submission across restarts`, async (context) => {
    const run = await subscriptionFixture(context, "hold");
    const initial = run.start();
    const admission = await event(initial.admitted);
    await event(run.received);
    assert.equal(run.requests.length, 1);
    if (interruption === "kill") {
      process.kill(admission.pid, "SIGKILL");
    } else {
      initial.close();
    }
    const stopped = await event(initial.done);
    assert.notEqual(stopped.code, 0);
    if (interruption === "close") {
      assert.match(stopped.stderr, /Durable graceful close completed/u);
    }
    run.release();
    run.credentials("expired");
    const resumed = await run.resume(admission.runId).done;
    assert.equal(resumed.code, 1, resumed.stderr);
    const report = probeReport(resumed.stdout);
    assert.equal(report.status, "budget_blocked");
    assert.equal(report.budget.held, 1);
    assert.equal(report.budget.reservations[0]?.sendId, run.requests[0]?.sendId);
    assert.equal(report.budget.remaining, 0);
    assert.deepEqual(probeReport((await run.resume(admission.runId).done).stdout), report);
    assert.equal(run.requests.length, 1);
  });
}

test("subscription qualifier cannot reinterpret a delivery UUID or accept a missing model or injected payload", async (context) => {
  assert.equal(isSubscriptionModel(undefined), false);
  assert.throws(() => requireProbePayload({ model: "other", service_tier: "priority" }));
  const delivery = await recoveryProject(context, "correct-first", undefined, {
    maximumSubmissions: 2,
  });
  const stopped = await delivery.startRun().done;
  assert.equal(stopped.code, 1);
  const runId = JSON.parse(stopped.stdout).runId;
  const probe = await subscriptionFixture(context);
  const confused = await probe.launch(
    ["--qualify-subscription", "--resume", runId],
    false,
    delivery.target.state,
  ).done;
  assert.equal(confused.code, 1);
  assert.match(confused.stderr, /Stored subscription qualification does not match/u);
  assert.equal(probe.requests.length, 0);
});

test("missing native catalog model stays waiting and route drift cannot wake the admitted effort", async (context) => {
  const run = await subscriptionFixture(context);
  writeFileSync(join(run.root, "missing-model"), "test");
  const result = await run.start().done;
  assert.equal(result.code, 1, result.stderr);
  const blocked = probeReport(result.stdout);
  assert.equal(blocked.status, "waiting");
  assert.equal(blocked.reason, "subscription_model_unavailable");
  assert.match(blocked.action ?? "", /explicitly resume/u);
  assert.equal(blocked.budget.remaining, 1);
  assert.equal(run.requests.length, 0);
  rmSync(join(run.root, "missing-model"));
  writeFileSync(join(run.root, "changed-route"), "test");
  const refused = probeReport((await run.resume(blocked.runId).done).stdout);
  assert.equal(refused.status, "waiting");
  assert.equal(refused.reason, "admitted_route_changed");
  assert.deepEqual(refused.route, blocked.route);
  assert.equal(run.requests.length, 0);
  rmSync(join(run.root, "changed-route"));
  const resumed = await run.resume(blocked.runId).done;
  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
  assert.equal(probeReport(resumed.stdout).status, "qualified");
  assert.equal(run.requests.length, 1);
});
