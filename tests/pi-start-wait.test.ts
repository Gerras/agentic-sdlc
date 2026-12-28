import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { readRiskPolicy } from "../src/controller/policy/risk.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { type Admission, readTransactionalRun, writeRun } from "../v2/workflow-state.js";
import { budgetProject } from "./fixtures/pi-budget.js";
import { change } from "./fixtures/pi-project.js";
import { editCount, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

/** Alters one admitted field in the test's own closed run to verify fail-closed resume. */
async function setAdmission<
  Field extends "startFingerprint" | "storeIdentity" | "traversalLimits" | "risk",
>(path: string, field: Field, value: Admission[Field]) {
  const storage = await openRunStorage(path);
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    return await root.commit(async (tx) => {
      const state = await readTransactionalRun(tx, root.id);
      const previous = state.admission[field];
      state.admission[field] = value;
      await writeRun(tx, root.id, state);
      return previous;
    }, ctx);
  } finally {
    await harness.close(ctx);
  }
}

test("retained start observes the original operator gate and report while B advances independently", async (context) => {
  const run = await recoveryProject(context, "durable-repair");
  const args = ["--project", run.target.project, "--revision", run.target.base, "--change", change];
  const aArgs = [
    ...args,
    "--request-key",
    "A",
    "--max-submissions",
    "14",
    "--await-repair-approval",
    "--await-exhaustion-decision",
  ];
  const first = reportOf((await run.launch(aArgs).done).stdout);
  assert.equal(first.status, "waiting");
  assert.ok(first.pending);
  assert.equal(run.provider.requests.length, 6);
  const original = readFileSync(first.reportPath);
  const b = reportOf(
    (await run.launch([...args, "--request-key", "B", "--max-submissions", "1"]).done).stdout,
  );
  assert.notEqual(b.runId, first.runId);
  assert.equal(run.provider.requests.length, 7);
  const replay = reportOf((await run.launch(aArgs).done).stdout);
  assert.equal(replay.runId, first.runId);
  assert.deepEqual(replay.pending, first.pending);
  assert.deepEqual(replay.budget, first.budget);
  assert.deepEqual(replay.attempts, first.attempts);
  assert.equal(replay.resumeRequired, true);
  assert.deepEqual(readFileSync(first.reportPath), original);
  assert.equal(run.provider.requests.length, 7);
  const store = join(run.target.state, first.runId, "workflow.sqlite");
  for (const field of ["startFingerprint", "storeIdentity"] as const) {
    const originalIdentity = await setAdmission(store, field, "");
    const invalid = await run.resume(first.runId, first.pending.token).done;
    assert.match(invalid.stderr, /Missing reserved run identity/u);
    assert.equal(run.provider.requests.length, 7);
    await setAdmission(store, field, originalIdentity);
  }
  for (const limits of [
    { repair: 2, run: 1 },
    { repair: 1, run: 0 },
    { repair: 1, run: 2, replan: 1 },
  ]) {
    const originalLimits = await setAdmission(store, "traversalLimits", limits);
    const invalid = await run.resume(first.runId, first.pending.token).done;
    assert.match(invalid.stderr, /Invalid admitted traversal limits/u);
    assert.equal(run.provider.requests.length, 7);
    assert.deepEqual(readFileSync(first.reportPath), original);
    await setAdmission(store, "traversalLimits", originalLimits);
  }
  assert.ok(first.risk);
  const originalRisk = await setAdmission(store, "risk", {
    level: first.risk.level,
    stages: first.risk.stages,
    policy: readRiskPolicy({ paths: { contracts: "low" } }),
  });
  const drift = await run.resume(first.runId, first.pending.token).done;
  assert.match(drift.stderr, /Admitted task risk or requirements changed/u);
  assert.equal(run.provider.requests.length, 7);
  assert.deepEqual(readFileSync(first.reportPath), original);
  await setAdmission(store, "risk", originalRisk);
  const accepted = reportOf((await run.resume(first.runId, first.pending.token).done).stdout);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.repairs, 1);
  assert.equal(accepted.decisions.length, 1);
  assert.ok(accepted.attempts[1]);
  assert.equal(editCount(accepted.attempts[1].root), 1);
  assert.equal(run.provider.requests.length, 11);
  const finalReplay = await run.launch(aArgs).done;
  assert.deepEqual(reportOf(finalReplay.stdout), accepted);
  assert.equal(run.provider.requests.length, 11);
  const history = JSON.parse(
    (await run.launch(["--history", "--project", run.target.project, "--change", change]).done)
      .stdout,
  );
  assert.equal(history.latest, b.runId);
  assert.deepEqual(
    history.runs.map((entry: { runId: string }) => entry.runId),
    [first.runId, b.runId],
  );
});

test("history uses native failure evidence rather than a stale terminal report or an exhausted count", async (context) => {
  const run = await budgetProject(context, { mode: "missing-plan" });
  const attempt = run.start(2);
  const admitted = await attempt.admitted;
  const result = await attempt.done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Missing Plan binding/u);
  assert.equal(run.provider.requests.length, 2);
  const path = join(run.target.state, admitted.runId, "report.json");
  const committed = reportOf(readFileSync(path, "utf8"));
  assert.equal(committed.status, "unverified");
  const damaged = JSON.stringify({ runId: admitted.runId, status: "accepted" });
  writeFileSync(path, damaged);
  const history = JSON.parse(
    (await run.launch(["--history", "--project", run.target.project, "--change", change]).done)
      .stdout,
  );
  assert.equal(history.runs[0].workflowStatus, "unverified");
  assert.equal(history.runs[0].budget.remaining, 0);
  assert.equal(history.runs[0].budgetBlocker, undefined);
  assert.equal(readFileSync(path, "utf8"), damaged);
  assert.equal(run.provider.requests.length, 2);
  const reopened = await run.resume(admitted.runId).done;
  assert.match(reopened.stderr, /Missing Plan binding/u);
  assert.deepEqual(reportOf(readFileSync(path, "utf8")), committed);
  assert.equal(run.provider.requests.length, 2);
});
