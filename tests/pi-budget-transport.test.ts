import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  DEFAULT_COMPACTION_SETTINGS,
  estimateTokens,
  shouldCompact,
} from "@earendil-works/pi-coding-agent";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openRunStorage } from "../v2/durable-storage.js";
import { readBudget } from "../v2/inference-budget.js";
import { assertCounted, budgetProject } from "./fixtures/pi-budget.js";
import { event, reportOf } from "./fixtures/pi-recovery.js";
import { messageText, object } from "./fixtures/pi-script-input.js";

test("native retry spends the last received failure and cannot use an alternate model or resend", async (context) => {
  let first = true;
  const run = await budgetProject(context, {
    alternate: true,
    hook: () => {
      if (first) {
        first = false;
        return { status: 429, headers: { "Retry-After": "0" } };
      }
    },
  });
  const initial = run.start(1);
  const result = await initial.done;
  assert.equal(result.code, 1, result.stderr);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "budget_blocked");
  assert.equal(report.budget.reservations[0]?.httpStatus, 429);
  assert.equal(report.budget.reservations[0]?.status, "settled");
  assert.equal(report.budget.reservations[0]?.usage, null);
  assert.equal(run.alternate?.requests.length, 0);
  assertCounted(report, run.provider.sendIds);
  assert.equal(run.provider.requests.length, 1);
  assert.deepEqual(reportOf((await run.resume(report.runId).done).stdout), report);
  assert.equal(run.provider.requests.length, 1);
});

test("each actual retry and tool follow-up has a separate reservation retained across workflow writes", async (context) => {
  let first = true;
  const run = await budgetProject(context, {
    hook: () => {
      if (first) {
        first = false;
        return { status: 429, headers: { "Retry-After": "0" } };
      }
    },
  });
  const result = await run.start(7).done;
  assert.equal(result.code, 0, result.stderr);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "accepted");
  assert.ok(report.plan);
  assert.equal(report.budget.held, 0);
  assert.equal(report.budget.settled, 7);
  assert.equal(report.budget.remaining, 0);
  assertCounted(report, run.provider.sendIds);
  assert.equal(run.provider.requests.length, 7);
  assert.equal(run.provider.arrivals.length, 7);
  const [failed, retry, followup] = report.budget.reservations;
  assert.ok(failed && retry && followup);
  assert.equal(failed.httpStatus, 429);
  assert.equal(failed.usage, null);
  assert.equal(retry.invocationId, failed.invocationId);
  assert.equal(retry.sessionId, failed.sessionId);
  assert.equal(retry.httpStatus, 200);
  assert.notEqual(retry.sendId, failed.sendId);
  assert.equal(followup.invocationId, retry.invocationId);
  assert.notEqual(followup.sendId, retry.sendId);
  assert.equal(followup.sessionId, retry.sessionId);
  assert.equal(retry.usage?.input, 10);
  assert.equal(retry.usage?.output, 10);
  assert.equal(report.budget.reservations.filter((item) => item.usage !== null).length, 6);
  assert.equal(report.budget.observedResponses, 6);
  assert.equal(report.budget.observedUsage.totalTokens, 120);
  // All workflow phases committed snapshots after the transport wrote the independent budget doc.
  assert.equal(report.attempts[0]?.review?.result?.decision, "approved");
  assert.deepEqual(reportOf((await run.resume(report.runId).done).stdout), report);
  assert.equal(run.provider.requests.length, 7);
});

test("local 307 cannot submit a redirected POST or replay its uncertain reservation", async (context) => {
  const run = await budgetProject(context, {
    hook: () => ({ status: 307, headers: { Location: "/v1/redirect-target" } }),
  });
  const result = await run.start(1).done;
  assert.equal(result.code, 1, result.stderr);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "budget_blocked");
  assert.equal(report.budget.held, 1);
  assert.match(report.fault ?? "", /unresolvedSendId/u);
  assert.ok(report.fault?.includes(run.provider.sendIds[0] ?? "missing"));
  assertCounted(report, run.provider.sendIds);
  assert.equal(run.provider.requests.length, 1);
  assert.deepEqual(reportOf((await run.resume(report.runId).done).stdout), report);
  assert.equal(run.provider.requests.length, 1);
});

test("large native read with one call remaining produces no compaction summary", async (context) => {
  const run = await budgetProject(context, { large: true });
  const result = await run.start(2).done;
  assert.equal(result.code, 1, result.stderr);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "budget_blocked");
  assert.ok(report.plan);
  assert.equal(run.provider.requests.length, 2);
  assertCounted(report, run.provider.sendIds);
  const followup = run.provider.requests[1];
  assert.ok(followup);
  assert.match(followup, /"tool_call_id":"plan_read"/u);
  const data = object(JSON.parse(followup));
  assert.ok(Array.isArray(data.messages));
  const tool = data.messages.map(object).find((message) => message.tool_call_id === "plan_read");
  assert.ok(tool);
  const text = messageText(tool);
  const estimate = estimateTokens({
    role: "toolResult",
    toolCallId: "plan_read",
    toolName: "read",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 0,
  });
  assert.ok(estimate > 8192);
  assert.ok(shouldCompact(estimate, 8192, { ...DEFAULT_COMPACTION_SETTINGS, enabled: true }));
  assert.ok(!shouldCompact(estimate, 8192, { ...DEFAULT_COMPACTION_SETTINGS, enabled: false }));
  assert.ok(report.budget.reservations.every((item) => item.role === "planner"));
  assert.equal(report.budget.remaining, 0);
  assert.deepEqual(reportOf((await run.resume(report.runId).done).stdout), report);
  assert.equal(run.provider.requests.length, 2);
});

test("invalid structured Plan stops without SDK output repair even with spare capacity", async (context) => {
  const run = await budgetProject(context, { mode: "missing-plan" });
  const initial = run.start(3);
  const admission = await event(initial.admitted);
  const result = await initial.done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Missing Plan binding|Incompatible Plan/u);
  assert.equal(run.provider.requests.length, 2);
  const storage = await openRunStorage(join(run.target.state, admission.runId, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    const budget = await readBudget(harness, root.id, ctx);
    assert.equal(budget.settled, 2);
    assert.equal(budget.remaining, 1);
    assert.deepEqual(
      budget.reservations.map((item) => item.sendId),
      run.provider.sendIds,
    );
  } finally {
    await harness.close(ctx);
  }
});

test("native provider retry limit and disabled outer retry/fallback hold with spare capacity", async (context) => {
  const run = await budgetProject(context, {
    alternate: true,
    hook: () => ({ status: 429, headers: { "Retry-After": "0" } }),
  });
  const initial = run.start(5);
  const admission = await event(initial.admitted);
  const result = await initial.done;
  assert.equal(result.code, 1);
  assert.equal(run.provider.requests.length, 2);
  assert.equal(run.alternate?.requests.length, 0);
  const report = reportOf(
    readFileSync(join(run.target.state, admission.runId, "report.json"), "utf8"),
  );
  assert.equal(report.status, "unverified");
  assert.equal(report.budget.remaining, 3);
  assert.equal(report.budget.settled, 2);
  assert.ok(
    report.budget.reservations.every((item) => item.httpStatus === 429 && item.usage === null),
  );
  assertCounted(report, run.provider.sendIds);
});

test("native model payload override cannot send on an unqualified model", async (context) => {
  const run = await budgetProject(context, { overrideModel: "alternate" });
  const initial = run.start(3);
  const admission = await event(initial.admitted);
  const result = await initial.done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Unqualified native inference payload model/u);
  assert.equal(run.provider.requests.length, 0);
  const report = reportOf(
    readFileSync(join(run.target.state, admission.runId, "report.json"), "utf8"),
  );
  assert.equal(report.budget.reservations.length, 0);
  assert.equal(report.budget.remaining, 3);
});

test("HTTP 421 cannot replay a one-shot native POST below its single reservation", async (context) => {
  const run = await budgetProject(context, { hook: () => ({ status: 421 }) });
  const initial = run.start(1);
  const { runId } = await event(initial.admitted);
  const result = await initial.done;
  assert.equal(result.code, 1, result.stderr);
  assert.equal(run.provider.arrivals.length, 1);
  assert.equal(run.provider.arrivals[0]?.method, "POST");
  assert.ok((run.provider.arrivals[0]?.bytes ?? 0) > 0);
  const report = reportOf(readFileSync(join(run.target.state, runId, "report.json"), "utf8"));
  assert.equal(report.status, "unverified");
  assert.equal(report.budget.held, 0);
  assert.equal(report.budget.settled, 1);
  assert.equal(report.budget.reservations[0]?.httpStatus, 421);
  assertCounted(report, run.provider.sendIds);
  for (let i = 0; i < 2; i += 1) {
    assert.equal((await run.resume(runId).done).code, 1);
    assert.deepEqual(
      reportOf(readFileSync(join(run.target.state, runId, "report.json"), "utf8")),
      report,
    );
  }
  assert.equal(run.provider.arrivals.length, 1);
});
