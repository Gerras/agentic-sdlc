import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../src/controller/intake/openspec.js";
import { writeFixture } from "./fixtures/intake-cli.js";
import { exportDelta } from "./fixtures/intake-export.js";
import { resumeRun, runRows, statusRun } from "./fixtures/run-cli.js";
import {
  assertPlanCheckpoint,
  planCheckpointRows,
  queuePlan,
  type RunFixture,
} from "./fixtures/run-plan.js";

function resumeWithProbe(fixture: RunFixture, runId: string, behavior: string) {
  const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
  const probe = new URL("./fixtures/plan-adapter-probe.js", import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    ["--import", probe, cli, "resume", "--run", runId, "--state-dir", fixture.stateDir],
    {
      cwd: dirname(fixture.project),
      env: { ...process.env, HARNESS_TEST_PLAN_BEHAVIOR: behavior },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const output: unknown = JSON.parse(result.stdout);
  assert.ok(isRecord(output));
  return { output, diagnostics: result.stderr };
}

test("fresh CLI resumes persist failures and stop dispatch when the Plan retry limit is reached", async (t) => {
  const { fixture, started, entry, pending } = await queuePlan(t, "plan-retry-budget");
  const { runId } = started;
  const first = resumeWithProbe(fixture, runId, "failed");
  assert.match(first.diagnostics, /^Planner invoked$/m);
  assert.partialDeepStrictEqual(first.output, {
    runId,
    deliveryEntry: entry,
    transition: "failed",
    planRetry: { failures: [{ generation: 2, status: "failed" }], attemptsRemaining: 1 },
  });
  const second = resumeWithProbe(fixture, runId, "invalid_output");
  assert.match(second.diagnostics, /^Planner invoked$/m);
  const retry = {
    failures: [
      { generation: 2, status: "failed" },
      { generation: 3, status: "invalid_output" },
    ],
    attemptsRemaining: 0,
    blocker: "Planner retry limit reached",
  };
  assert.partialDeepStrictEqual(second.output, { runId, transition: "blocked", planRetry: retry });
  assert.deepEqual(planCheckpointRows(fixture), pending);
  assert.partialDeepStrictEqual((await statusRun(fixture, runId)).output, { planRetry: retry });

  const before = runRows(fixture);
  const stopped = resumeWithProbe(fixture, runId, "success");
  assert.doesNotMatch(stopped.diagnostics, /^Planner invoked$/m);
  assert.partialDeepStrictEqual(stopped.output, { runId, transition: "blocked", planRetry: retry });
  assert.deepEqual(planCheckpointRows(fixture), pending);
  assert.deepEqual(runRows(fixture), before);
});

test("the planner reads sealed scenario text after the working checkout changes", async (t) => {
  const queued = await queuePlan(t, "planner-reads-sealed-text");
  const { fixture, started } = queued;
  const original = "the export renders it as `0`";
  const changed = "the export renders it as `zero`";
  const revised = exportDelta
    .replace(original, changed)
    .replace("render stored zero as a plain zero", "write stored zero as a word");
  assert.notEqual(revised, exportDelta);
  writeFixture(fixture.changeRoot, { "specs/export/spec.md": revised });

  const resumed = resumeWithProbe(fixture, started.runId, "success");
  const transcript = resumed.diagnostics.split(/\r?\n/u);
  const marker = transcript.indexOf("Planner invoked");
  assert.notEqual(marker, -1);
  const payload = transcript[marker + 1];
  assert.ok(payload);
  const scenarios: unknown = JSON.parse(payload);
  assert.ok(Array.isArray(scenarios));
  const storedZero = scenarios.find(
    (scenario: unknown) =>
      isRecord(scenario) && scenario.id === "export#Format%20zero/Stored%20zero",
  );
  assert.partialDeepStrictEqual(storedZero, {
    id: "export#Format%20zero/Stored%20zero",
    requirementText: "The export SHALL render stored zero as a plain zero.",
    text: "- **WHEN** a stored quantity is zero\n- **THEN** the export renders it as `0`",
  });
  assert.equal(resumed.output.transition, "committed");
  assertPlanCheckpoint(queued);
});

test("a fresh CLI can accept a successful retry while retaining its earlier failure", async (t) => {
  const queued = await queuePlan(t, "recover-planner-retry");
  const { fixture, started } = queued;
  const { runId } = started;
  const failed = resumeWithProbe(fixture, runId, "invalid_output");
  assert.partialDeepStrictEqual(failed.output, {
    transition: "invalid_output",
    planRetry: { failures: [{ generation: 2, status: "invalid_output" }], attemptsRemaining: 1 },
  });
  const resumed = await resumeRun(fixture, runId);
  assert.equal(resumed.transition, "committed");
  const { receipt } = assertPlanCheckpoint(queued);
  assert.partialDeepStrictEqual(resumed.output, {
    runId,
    deliveryPlan: receipt,
    planRetry: { failures: [{ generation: 2, status: "invalid_output" }] },
  });
});
