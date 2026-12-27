import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openRunStorage } from "../v2/durable-storage.js";
import { readTransactionalRun, writeRun } from "../v2/workflow-state.js";
import { budgetProject } from "./fixtures/pi-budget.js";
import { docker, qualifyCheck, startedContainer } from "./fixtures/pi-check-process.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

const tty = new URL("./fixtures/pi-progress-tty.js", import.meta.url);
const checkDelayMs = 7000;
const displayTimeoutMs = 15_000;
const displayWaitMs = 5000;
const displayPollMs = 25;

test("terminal replay validates native acceptance before rendering persisted check or review claims", async (context) => {
  const run = await recoveryProject(context, "approve", undefined, {
    preload: tty,
    env: { PI_TEST_STDOUT_TTY: "1", PI_TEST_TTY_WIDTH: "80" },
  });
  const first = await run.startRun().done;
  assert.equal(first.code, 0, first.stderr);
  const summary = JSON.parse(first.stdout);
  const bytes = readFileSync(join(run.target.state, summary.report));
  const replay = await run.resume(summary.runId).done;
  assert.equal(replay.code, 0, replay.stderr);
  assert.deepEqual(JSON.parse(replay.stdout), summary);
  assert.match(replay.stderr, /Check quantity on A: passed/u);
  assert.match(
    replay.stderr,
    /^\[pi\] Budget 6 spent \| 0 held \| 58\/64 left \| 120 observed tokens\s*$/mu,
  );
  assert.equal(run.provider.arrivals.length, 6);
  const storage = await openRunStorage(join(run.target.state, summary.runId, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    await root.commit(async (tx) => {
      const state = await readTransactionalRun(tx, root.id);
      const check = state.attempts[0]?.checks[0];
      assert.ok(check);
      check.passed = false;
      await writeRun(tx, root.id, state);
    }, ctx);
  } finally {
    await harness.close(ctx);
  }
  const rejected = await run.resume(summary.runId).done;
  assert.notEqual(rejected.code, 0);
  assert.equal(rejected.stdout.trim(), "");
  assert.doesNotMatch(
    rejected.stderr,
    /Check quantity on A: passed|Review A: approved|awaiting developer review/u,
  );
  assert.match(rejected.stderr, /Delivery stopped/u);
  assert.deepEqual(readFileSync(join(run.target.state, summary.report)), bytes);
  assert.equal(run.provider.arrivals.length, 6);
});

for (const sink of ["throw", "backpressure"]) {
  test(`terminal output stops on ${sink} without replacing the application error`, () => {
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL("./fixtures/pi-display-fault.js", import.meta.url)), sink],
      { timeout: displayTimeoutMs, windowsHide: true },
    );
  });
}

test(`a disconnected terminal sink cannot prevent native acceptance or stall inference`, async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "pi-display-sink-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const marker = join(directory, "display");
  const received = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  context.after(() => released.resolve());
  let first = true;
  const run = await recoveryProject(
    context,
    "approve",
    async () => {
      if (first) {
        first = false;
        received.resolve();
        await released.promise;
      }
    },
    {
      preload: tty,
      env: { PI_TEST_DISPLAY_MARKER: marker },
    },
  );
  const initial = run.startRun();

  await event(initial.admitted);
  await event(received.promise);
  assert.match(initial.display(), /\[pi\] Role planner/u);
  initial.disconnectDisplay();
  released.resolve();

  const result = await event(initial.done);
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "accepted");
  assert.equal(report.budget.settled, 6);
  assert.equal(run.provider.arrivals.length, 6);
  assert.equal(report.attempts[0]?.checks[0]?.passed, true);
  assert.equal(report.attempts[0]?.review?.result?.decision, "approved");
  assert.ok(existsSync(marker), "The actual display failure must have occurred");
  const observed = readFileSync(marker, "utf8");

  assert.match(observed, /EPIPE|ERR_STREAM_DESTROYED/u);
  context.diagnostic(`Closed stderr emitted ${observed}`);
});

/** Reads the actual in-progress stderr without waiting for the supervised CLI's final result. */
async function waitForDisplay(current: () => string, pattern: RegExp) {
  const end = Date.now() + displayWaitMs;
  while (Date.now() < end) {
    const text = current();
    if (pattern.test(text)) {
      return text;
    }
    await delay(displayPollMs);
  }
  assert.match(current(), pattern);
  return current();
}

test("TTY progress leaves stdin close independent of the check and resumes the committed run", async (context) => {
  const run = await recoveryProject(context, "approve", undefined, {
    preload: tty,
    closeOnInput: true,
  });
  qualifyCheck(
    run.target,
    `async () => { await new Promise(resolve => setTimeout(resolve, ${checkDelayMs})); assert.equal(formatQuantity(0), "0"); }`,
  );
  const initial = run.startRun();
  const admission = await event(initial.admitted);
  const container = await startedContainer(admission.runId);
  const running = await waitForDisplay(
    initial.display,
    /\[pi\] Check quantity on [a-f0-9]{12}: running/u,
  );
  assert.equal(docker("inspect", "--format", "{{.State.Running}}", container.id), "true");
  assert.match(running, /Stage: Verify candidate A/u);
  assert.doesNotMatch(running, /Check quantity on A: passed|awaiting developer review/u);
  assert.match(running, /\[pi\] Provisional implementer tool edit: completed src\/quantity.mjs/u);
  initial.close();
  const stopped = await event(initial.done);
  assert.notEqual(stopped.code, 0);
  assert.match(stopped.stderr, /Durable graceful close completed/u);
  assert.equal(docker("ps", "-a", "--filter", `id=${container.id}`, "--format", "{{.ID}}"), "");
  assert.equal(run.provider.requests.length, 4);
  const resumed = await run.resume(admission.runId).done;
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(reportOf(resumed.stdout).runId, admission.runId);
  assert.match(resumed.stderr, /\[pi\] Candidate A [a-f0-9]{12} sealed/u);
  assert.match(resumed.stderr, /accepted, awaiting developer review/u);
  assert.equal(run.provider.requests.length, 6);
});

test("TTY progress leaves the native SIGINT close and held inference reservation intact", async (context) => {
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  context.after(() => release.resolve());
  const directory = mkdtempSync(join(tmpdir(), "pi-display-signal-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const signalFile = join(directory, "signal");
  const run = await budgetProject(context, {
    preload: tty,
    ...(process.platform === "win32"
      ? { env: { PI_TEST_SIGNAL_FILE: signalFile, PI_TEST_SIGNAL: "SIGINT" } }
      : {}),
    hook: async () => {
      received.resolve();
      await release.promise;
    },
  });
  const initial = run.start(1);
  const admission = await event(initial.admitted);
  await event(received.promise);
  if (process.platform === "win32") {
    writeFileSync(signalFile, "deliver");
  } else {
    process.kill(admission.pid, "SIGINT");
  }
  const stopped = await event(initial.done);
  assert.notEqual(stopped.code, 0);
  assert.match(stopped.stderr, /Durable graceful close completed/u);
  rmSync(signalFile, { force: true });
  release.resolve();
  const reopened = await run.resume(admission.runId).done;
  const report = reportOf(reopened.stdout);
  assert.equal(report.runId, admission.runId);
  assert.equal(report.budget.held, 1);
  assert.equal(report.budget.remaining, 0);
  assert.match(reopened.stderr, /\[pi\] Budget 0 spent \| 1 held \| 0\/1 left/u);
  assert.equal(run.provider.arrivals.length, 1);
});
