import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { digest, patchBytes } from "../v2/candidate.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { readBudget } from "../v2/inference-budget.js";
import { readRun, readTransactionalRun, writeRun } from "../v2/workflow-state.js";
import { challengeReceipts } from "./fixtures/pi-evidence.js";
import { readOnlyStatus } from "./fixtures/pi-project.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { verifyExport } from "./fixtures/pi-verify-export.js";

/** Reads the native terminal outcome and original evidence directly once the killed owner exits. */
async function committedRun(directory: string) {
  const storage = await openRunStorage(join(directory, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    const state = await readRun(harness, root.id, ctx);
    assert.ok(state.workflowTask);
    const task = await harness.getTask(state.workflowTask, ctx);
    assert.equal(task?.state.status, "terminal");
    assert.ok(task?.state.status === "terminal" && task.state.outcome.status === "completed");
    const acceptance = task.state.outcome.result;
    assert.ok(acceptance && "candidateDigest" in acceptance);
    const budget = await readBudget(harness, root.id, ctx);
    return { state, acceptance, budget, task };
  } finally {
    await harness.close(ctx);
  }
}

/** Allocates the test's actual dispatch/process observation log away from the candidate workspaces. */
function effectTrace(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pi-acceptance-effects-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const trace = join(root, "effects.txt");
  writeFileSync(trace, "");
  return { root, trace };
}

/** Stages fixture inputs and reads their Git status without opening a visible console. */
function git(root: string, ...args: string[]) {
  return execFileSync("git", args, { cwd: root, windowsHide: true, encoding: "utf8" });
}

/** Replaces a derived output by a real hard link to an independent non-output sentinel. */
function damageWithLink(path: string, sentinel: string) {
  writeFileSync(sentinel, "sentinel must remain intact");
  unlinkSync(path);
  linkSync(sentinel, path);
}

/** Changes one committed observation through native storage to simulate corrupt terminal evidence. */
async function corruptTerminal(directory: string) {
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
      assert.equal(state.status, "accepted");
      const check = state.attempts[0]?.checks[0];
      assert.ok(check);
      check.stdout += "\nchanged committed observation";
      await writeRun(tx, root.id, state);
    }, ctx);
  } finally {
    await harness.close(ctx);
  }
}

for (const mode of ["correct-first", "durable-repair"] as const) {
  test(`terminal native acceptance of ${mode} republishes the original patch and report without any effect replay`, async (context) => {
    const { root: traceRoot, trace } = effectTrace(context);
    const run = await recoveryProject(context, mode, undefined, {
      preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
      env: { PI_TERMINAL_EFFECTS: trace, PI_TEST_KILL_AT: "Acceptance committed" },
    });
    const { project, base } = run.target;
    writeFileSync(join(project, "staged.txt"), "staged");
    git(project, "add", "staged.txt");
    writeFileSync(join(project, "src", "quantity.mjs"), "unstaged user source");
    writeFileSync(join(project, "untracked.txt"), "untracked");
    const status = git(project, ...readOnlyStatus);
    const index = readFileSync(join(project, ".git", "index"));
    const userBytes = digest(project);

    const initial = run.startRun(mode === "durable-repair");
    const admitted = await event(initial.admitted);
    const directory = join(run.target.state, admitted.runId);
    const reportPath = join(directory, "report.json");
    let token: string | undefined;
    let stopped = await initial.done;
    let priorReport: Buffer | undefined;
    if (mode === "durable-repair") {
      assert.equal(stopped.code, 1, stopped.stderr);
      const waiting = reportOf(stopped.stdout);
      assert.equal(waiting.status, "waiting");
      assert.ok(waiting.pending);
      token = waiting.pending.token;
      priorReport = readFileSync(reportPath);
      stopped = await run.resume(admitted.runId, token).done;
    }
    assert.notEqual(stopped.code, 0, stopped.stderr);
    assert.match(
      stopped.stderr,
      new RegExp(`Acceptance committed ${admitted.runId} PID \\d+`, "u"),
    );
    assert.equal(stopped.stdout, "");
    const original = await committedRun(directory);
    assert.equal(original.state.status, "accepted");
    if (mode === "correct-first") {
      challengeReceipts(original.state);
    }
    assert.equal(original.state.repairs, mode === "durable-repair" ? 1 : 0);
    assert.deepEqual(original.state.admission.traversalLimits, { repair: 1, run: 1 });
    const final = original.state.attempts.at(-1);
    assert.ok(final);
    assert.equal(existsSync(final.patchPath), false, "final patch was not yet published");
    if (priorReport) {
      assert.deepEqual(readFileSync(reportPath), priorReport);
      writeFileSync(reportPath, "damaged prior report");
    } else {
      assert.equal(existsSync(reportPath), false);
    }
    assert.equal(original.acceptance.candidateDigest, final.candidate.digest);
    assert.equal(original.acceptance.patchDigest, final.candidate.patchDigest);
    assert.equal(original.acceptance.verifiedScenarios.length, 2);
    assert.equal(run.provider.requests.length, mode === "durable-repair" ? 10 : 6);

    // Reopening cannot redispatch a role or reconstruct its candidate workspace from disk.
    for (const attempt of original.state.attempts) {
      if (existsSync(attempt.patchPath)) {
        unlinkSync(attempt.patchPath);
      }
      renameSync(
        attempt.root,
        join(directory, `retired-output-${attempt.candidate.binding.invocationId}`),
      );
    }
    unlinkSync(join(run.target.profile, "models.json"));
    const effects = readFileSync(trace);
    const entries = effects.toString().split("\n").filter(Boolean);
    assert.equal(
      entries.filter((entry) => entry === "role").length,
      mode === "durable-repair" ? 5 : 3,
    );
    assert.equal(
      entries.filter((entry) => entry === "check-create").length,
      mode === "durable-repair" ? 3 : 2,
    );
    assert.equal(
      entries.filter((entry) => entry === "decision").length,
      mode === "durable-repair" ? 1 : 0,
    );
    assert.equal(
      entries.filter((entry) => entry === "check-attach").length,
      mode === "durable-repair" ? 3 : 2,
    );
    assert.ok(entries.includes("scheduler") && entries.includes("tool") && entries.includes("git"));
    const first = await run.resume(admitted.runId).done;
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stderr, /Test installed profile revision active/u);
    const accepted = reportOf(first.stdout);
    assert.deepEqual(accepted.acceptance, original.acceptance);
    assert.deepEqual(accepted.attempts, original.state.attempts);
    assert.deepEqual(accepted.budget, original.budget);
    assert.deepEqual(accepted.decisions, original.state.decisions);
    assert.equal(accepted.runId, admitted.runId);
    const report = readFileSync(reportPath);
    for (const attempt of accepted.attempts) {
      assert.deepEqual(readFileSync(attempt.patchPath), patchBytes(attempt.candidate));
    }

    const reportSentinel = join(traceRoot, "report-sentinel");
    const patchSentinel = join(traceRoot, "patch-sentinel");
    damageWithLink(reportPath, reportSentinel);
    damageWithLink(final.patchPath, patchSentinel);
    const second = await run.resume(admitted.runId).done;
    assert.equal(second.code, 0, second.stderr);
    assert.match(second.stderr, /Test installed profile revision active/u);
    assert.equal(second.stdout, first.stdout);
    assert.deepEqual(readFileSync(reportPath), report);
    assert.deepEqual(readFileSync(final.patchPath), patchBytes(final.candidate));
    assert.equal(readFileSync(reportSentinel, "utf8"), "sentinel must remain intact");
    assert.equal(readFileSync(patchSentinel, "utf8"), "sentinel must remain intact");
    if (token) {
      const stale = await run.resume(admitted.runId, token).done;
      assert.equal(stale.code, 1);
      assert.match(stale.stderr, /Incompatible or stale operator decision/u);
    }
    assert.deepEqual(readFileSync(trace), effects);
    assert.deepEqual(await committedRun(directory), original);
    assert.equal(run.provider.requests.length, mode === "durable-repair" ? 10 : 6);

    verifyExport(
      project,
      base,
      final,
      original.state.admission.checks,
      join(dirname(project), "independent-export"),
    );
    assert.equal(digest(project), userBytes);
    assert.equal(git(project, ...readOnlyStatus), status);
    assert.deepEqual(readFileSync(join(project, ".git", "index")), index);
    if (mode === "durable-repair") {
      await corruptTerminal(directory);
      unlinkSync(reportPath);
      unlinkSync(final.patchPath);
      const corrupt = await run.resume(admitted.runId).done;
      assert.equal(corrupt.code, 1);
      assert.match(corrupt.stderr, /Native terminal acceptance binding changed/u);
      assert.equal(existsSync(reportPath), false);
      assert.equal(existsSync(final.patchPath), false);
      assert.deepEqual(readFileSync(trace), effects);
      assert.equal(run.provider.requests.length, 10);
    }
  });
}
