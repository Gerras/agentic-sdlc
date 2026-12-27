import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { digest } from "../v2/candidate.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("a scoped replan proposes a revision while preserving both attempts", async (t) => {
  const run = await recoveryProject(t, "new-finding");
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
  assert.equal(parked.traversals.run.remaining, 1);
  assert.equal(parked.traversals.replan?.remaining, 1);
  assert.equal(run.provider.arrivals.length, 10);
  assert.match((await run.launch(args).done).stderr, /Conflicting start request key/u);
  const choice = `replan:${pending.token}`;
  const final = await run.resume(runId, choice).done;
  const report = reportOf(final.stdout);
  const proposal = report.replan?.proposal;
  assert.ok(proposal);
  assert.deepEqual(report.decisions, [{ ...pending, action: "replan" }]);
  assert.equal(report.repairs, 1);
  assert.deepEqual(report.traversals.run, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(report.traversals.replan, { limit: 1, used: 1, remaining: 0 });
  assert.equal(report.status, "unverified");
  assert.equal(report.acceptance, undefined);
  assert.match(report.reviewHandoff?.reason ?? "", /Replan proposed/u);
  assert.notEqual(proposal.receipt.sessionId, parked.plan.receipt.sessionId);
  assert.equal(proposal.receipt.initialMessages, 0);
  assert.equal(proposal.receipt.worker.root, b.root);
  assert.deepEqual(proposal.receipt.tools, ["read"]);
  assert.ok(proposal.receipt.toolEvents.some((tool) => tool.name === "read" && !tool.error));
  assert.equal(proposal.receipt.invocationId, report.replan?.invocationId);
  assert.notDeepEqual(proposal.accepted.steps, parked.plan.accepted.steps);
  assert.deepEqual(proposal.accepted.writeScope, parked.plan.accepted.writeScope);
  assert.deepEqual(proposal.accepted.checks, parked.plan.accepted.checks);
  assert.deepEqual(proposal.accepted.scenarios, parked.plan.accepted.scenarios);
  const request = JSON.parse(proposal.receipt.prompt.split("\n").at(-1) ?? "");
  assert.deepEqual(request.replan.previousPlan, parked.plan.accepted);
  assert.deepEqual(request.replan.repairCause, parked.repairCause);
  assert.deepEqual(request.replan.review, b.review.result);
  assert.deepEqual(request.replan.candidate, b.candidate);
  assert.deepEqual(
    request.replan.checks.map((check: { binding: unknown }) => check.binding),
    b.checks.map((check) => check.binding),
  );
  assert.deepEqual(report.plan, parked.plan);
  assert.deepEqual(report.attempts, parked.attempts);
  assert.equal(digest(b.root), b.candidate.digest);
  assert.equal(report.budget.remaining, 0);
  assert.deepEqual(report.budget.reservations.slice(0, 10), parked.budget.reservations);
  assert.equal(run.provider.arrivals.length, 12);
  const bytes = readFileSync(join(run.target.state, runId, "report.json"));
  assert.equal((await run.resume(runId).done).stdout, final.stdout);
  assert.deepEqual(readFileSync(report.reportPath), bytes);
  assert.equal(run.provider.arrivals.length, 12);
});
