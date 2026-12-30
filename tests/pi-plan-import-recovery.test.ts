import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { alterEvidence } from "./fixtures/pi-evidence.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitFixture } from "./fixtures/pi-risk.js";

/** Produces a native Plan, then selects it explicitly from the same state directory. */
async function planned(run: Awaited<ReturnType<typeof recoveryProject>>, limit: number) {
  const args = [
    "--project",
    run.target.project,
    "--change",
    change,
    "--max-submissions",
    String(limit),
  ];
  const result = await run.launch([...args, "--workflow", "plan"]).done;
  assert.equal(result.code, 0, result.stderr);
  const saved = reportOf(result.stdout);
  assert.equal(saved.status, "planned");
  return { saved, args, delivery: [...args, "--from-plan", saved.runId] };
}

/** Interrupts only the delivery CLI after the Run, Budget and workflow task commit. */
async function interruptedImport(t: TestContext, limit: number) {
  const directory = mkdtempSync(join(tmpdir(), "pi-plan-import-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "kill");
  const run = await recoveryProject(t, "approve", undefined, {
    preload: new URL("./fixtures/pi-kill-start.js", import.meta.url),
    env: { PI_TEST_START_KILL: path },
  });
  const { saved, delivery } = await planned(run, limit);
  const start = [...delivery, "--request-key", "delivery"];
  writeFileSync(path, "intent");
  const interrupted = await run.launch(start).done;
  assert.match(interrupted.stderr, /Interrupted intent/u);
  const id = readFileSync(path, "utf8");
  const observed = reportOf((await run.launch(start).done).stdout);
  assert.equal(observed.runId, id);
  assert.equal(observed.resumeRequired, true);
  assert.deepEqual(observed.plan, saved.plan);
  assert.deepEqual(observed.budget, saved.budget);
  assert.equal(observed.implementations.length, 0);
  assert.equal(run.provider.arrivals.length, 2);
  return { run, saved, start, id };
}

test("a changed producer cannot release Implement after a lost admission reply", async (t) => {
  const { run, id } = await interruptedImport(t, 6);
  await alterEvidence(join(run.target.state, id), (state) => {
    assert.ok(state.plan);
    state.plan.receipt.sessionId = "another session";
  });
  for (const _ of [1, 2]) {
    const result = await run.resume(id).done;
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Saved Plan inputs do not match/u);
    assert.equal(run.provider.arrivals.length, 2);
  }
});

for (const limit of [5, 6]) {
  test(`an imported Plan resumes once under its original ceiling of ${limit}`, async (t) => {
    const { run, saved, start, id } = await interruptedImport(t, limit);
    const result = await run.resume(id).done;
    const final = reportOf(result.stdout);
    assert.equal(final.status, limit === 6 ? "accepted" : "budget_blocked");
    assert.equal(final.budget.remaining, 0);
    assert.deepEqual(final.inheritedBudget, saved.budget);
    assert.deepEqual(final.plan, saved.plan);
    assert.equal(final.implementations.length, 1);
    assert.equal(Boolean(final.acceptance), limit === 6);
    assert.equal((await run.launch(start).done).stdout, result.stdout);
    assert.equal((await run.resume(id).done).stdout, result.stdout);
    assert.equal(run.provider.arrivals.length, limit);
  });
}

test("import refuses a changed base, budget, route or gate with no extra calls", async (t) => {
  const run = await recoveryProject(t, "approve");
  const { saved, args, delivery } = await planned(run, 6);
  for (const options of [
    ["--await-plan-approval"],
    ["--await-repair-approval"],
    ["--await-exhaustion-decision"],
    ["--workflow", "plan"],
    ["--from-plan", saved.runId],
    ["--subscription-delivery"],
  ]) {
    assert.equal((await run.launch([...delivery, ...options]).done).code, 1);
  }
  for (const mode of [
    ["--resume", saved.runId],
    ["--history", "--change", change],
  ]) {
    const result = await run.launch([...mode, "--from-plan", saved.runId]).done;
    assert.match(result.stderr, /require a local start/u);
  }
  const changed = await run.launch([...delivery, "--max-submissions", "7"]).done;
  assert.match(changed.stderr, /Saved Plan inputs do not match/u);
  const profile = join(run.target.profile, "models.json");
  const original = readFileSync(profile, "utf8");
  writeFileSync(profile, original.replace('"contextWindow":8192', '"contextWindow":16384'));
  assert.match((await run.launch(delivery).done).stderr, /Saved Plan inputs do not match/u);
  writeFileSync(profile, original);
  commitFixture(
    run.target,
    "src/quantity.mjs",
    'export function formatQuantity() { return "new"; }',
  );
  assert.match((await run.launch(delivery).done).stderr, /Saved Plan inputs do not match/u);
  assert.equal((await run.launch([...args, "--from-plan", "../bad"]).done).code, 1);
  assert.equal(run.provider.arrivals.length, 2);
});
