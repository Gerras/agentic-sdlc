import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readSavedPlan } from "../v2/plan-source.js";
import { alterEvidence } from "./fixtures/pi-evidence.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitRisk } from "./fixtures/pi-risk.js";

test("planning ends with a sealed Plan and no delivery effects", async (t) => {
  const run = await recoveryProject(t, "approve");
  const start = [
    "--project",
    run.target.project,
    "--change",
    change,
    "--max-submissions",
    "6",
    "--request-key",
    "saved-plan",
  ];
  const args = [...start, "--workflow", "plan"];
  const result = await run.launch(args).done;
  assert.equal(result.code, 0, result.stderr);
  const { runId, plan, acceptance, budget, implementations, attempts, patchPath, status } =
    reportOf(result.stdout);
  assert.equal(status, "planned");
  assert.ok(plan);
  assert.equal(plan.accepted.binding.runId, runId);
  assert.equal(plan.accepted.binding.invocationId, plan.receipt.invocationId);
  assert.deepEqual(plan.receipt.tools, ["read"]);
  assert.equal(acceptance, undefined);
  assert.equal(patchPath, undefined);
  assert.deepEqual(implementations, []);
  assert.deepEqual(attempts, []);
  assert.equal(budget.settled, 2);
  assert.equal(budget.remaining, 4);
  assert.equal((await run.resume(runId).done).stdout, result.stdout);
  assert.equal((await run.launch(args).done).stdout, result.stdout);
  assert.match((await run.launch(start).done).stderr, /Conflicting start request key/u);
  const history = await run.launch([
    "--project",
    run.target.project,
    "--change",
    change,
    "--history",
  ]).done;
  assert.match(history.stdout, /"workflowStatus": "planned"/u);
  assert.equal(run.provider.arrivals.length, 2);

  const directory = join(run.target.state, runId);
  const path = join(directory, "report.json");
  writeFileSync(path, "stale derived report");
  const source = await readSavedPlan(run.target.state, runId);
  assert.deepEqual(source.plan, plan);
  assert.deepEqual(source.reservations, budget.reservations);
  assert.equal(source.source.runId, runId);
  assert.equal(source.source.planDigest, plan.accepted.digest);
  assert.equal(source.source.invocationId, plan.receipt.invocationId);
  assert.equal(readFileSync(path, "utf8"), "stale derived report");
  assert.equal((await run.resume(runId).done).stdout, result.stdout);
  await alterEvidence(
    directory,
    (state) => {
      assert.ok(state.plan);
      state.plan.receipt.sessionId = "substituted";
    },
    "planned",
  );
  const refused = await run.resume(runId).done;
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Native saved Plan binding changed/u);
  await assert.rejects(
    readSavedPlan(run.target.state, runId),
    /Native saved Plan binding changed/u,
  );
  assert.equal(readFileSync(join(directory, "report.json"), "utf8").trim(), result.stdout.trim());
  assert.equal(run.provider.arrivals.length, 2);
});

test("planning cannot silently discard a gate or release elevated work", async (t) => {
  const run = await recoveryProject(t, "high-approve");
  commitRisk(run.target, { tasks: { "1.1": "high" } });
  const args = ["--project", run.target.project, "--change", change, "--workflow", "plan"];
  const gated = await run.launch([...args, "--await-plan-approval"]).done;
  assert.match(gated.stderr, /without delivery gates/u);
  const high = await run.launch(args).done;
  assert.match(high.stderr, /local low or medium risk/u);
  assert.equal(run.provider.arrivals.length, 0);
});
