import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { git } from "../v2/candidate.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { budgetProject } from "./fixtures/pi-budget.js";
import { change } from "./fixtures/pi-project.js";
import { event, reportOf } from "./fixtures/pi-recovery.js";

/** Calls the ordinary CLI with explicit retained start keys and immutable test inputs. */
function startArgs(target: { project: string; base: string }, key: string, count: number) {
  return [
    "--project",
    target.project,
    "--change",
    change,
    "--revision",
    target.base,
    "--request-key",
    key,
    "--max-submissions",
    String(count),
  ];
}

/** Selects the same admitted change's history independently of any provider configuration. */
function historyArgs(project: string) {
  return ["--history", "--project", project, "--change", change];
}

/** Counts the original native delivery task using the real closed per-run store. */
async function countDelivery(state: string, runId: string) {
  const storage = await openRunStorage(join(state, runId, "workflow.sqlite"));
  try {
    return (await storage.scanTasks({ kind: "sdlc.delivery" }, 100, undefined, ctx)).items.length;
  } finally {
    await storage.close(ctx);
  }
}

test("simultaneous same-key starts preserve a held send, reject conflicting bindings and keep B latest", async (context) => {
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const run = await budgetProject(context, {
    alternate: true,
    hook: async () => {
      calls++;
      if (calls === 1) {
        received.resolve();
        await release.promise;
      }
    },
  });
  context.after(() => release.resolve());
  const aArgs = startArgs(run.target, "A", 1);
  const a = run.launch(aArgs);
  const admission = await event(a.admitted);
  await event(received.promise);
  const simultaneous = await run.launch(aArgs).done;
  assert.equal(simultaneous.code, 1, simultaneous.stderr);
  assert.deepEqual(JSON.parse(simultaneous.stdout), {
    runId: admission.runId,
    status: "busy",
    change,
    resumeRequired: true,
  });
  const changedBudget = await run.launch(startArgs(run.target, "A", 2)).done;
  assert.match(changedBudget.stderr, /Conflicting start request key/u);
  assert.equal(run.provider.requests.length, 1);
  git(
    run.target.project,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "other revision",
  );
  const changedRevision = await run.launch(
    startArgs(
      { project: run.target.project, base: git(run.target.project, "rev-parse", "HEAD").trim() },
      "A",
      1,
    ),
  ).done;
  assert.match(changedRevision.stderr, /Conflicting start request key/u);
  const modelPath = join(run.target.profile, "models.json");
  const config = readFileSync(modelPath, "utf8");
  assert.ok(run.alternate);
  writeFileSync(modelPath, config.replace(run.provider.url, run.alternate.url));
  const changedRoute = await run.launch(aArgs).done;
  assert.match(changedRoute.stderr, /Conflicting start request key/u);
  assert.equal(run.alternate.requests.length, 0);
  writeFileSync(modelPath, config);
  const b = reportOf((await run.launch(startArgs(run.target, "B", 1)).done).stdout);
  assert.notEqual(b.runId, admission.runId);
  assert.equal(run.provider.requests.length, 2);
  const busyHistory = JSON.parse((await run.launch(historyArgs(run.target.project)).done).stdout);
  assert.equal(busyHistory.runs[0].status, "busy");
  assert.equal(busyHistory.runs[0].runId, admission.runId);
  assert.equal(busyHistory.runs[1].workflowStatus, "budget_blocked");
  assert.equal(busyHistory.latest, b.runId);
  process.kill(admission.pid, "SIGKILL");
  assert.notEqual((await a.done).code, 0);
  release.resolve();
  const replay = reportOf((await run.launch(aArgs).done).stdout);
  assert.equal(replay.runId, admission.runId);
  assert.equal(replay.budget.held, 1);
  assert.equal(replay.budget.reservations[0]?.sendId, run.provider.sendIds[0]);
  assert.equal(replay.resumeRequired, true);
  const resumed = reportOf((await run.resume(admission.runId).done).stdout);
  assert.deepEqual(resumed.budget, replay.budget);
  assert.equal(run.provider.requests.length, 2);
  const history = JSON.parse((await run.launch(historyArgs(run.target.project)).done).stdout);
  assert.equal(history.latest, b.runId);
  assert.equal(history.latestReport, `${b.runId}/report.json`);
  assert.deepEqual(
    history.runs.map((item: { runId: string }) => item.runId),
    [admission.runId, b.runId],
  );
  assert.deepEqual(
    history.runs.map((item: { report: string }) => item.report),
    [`${admission.runId}/report.json`, `${b.runId}/report.json`],
  );
  assert.equal(history.runs[0].budget.held, 1);
  assert.equal(history.runs[0].budget.remaining, 0);
  assert.equal(history.runs[0].workflowStatus, "budget_blocked");
  assert.equal(history.runs[1].workflowStatus, "budget_blocked");
  assert.match(history.runs[0].budgetBlocker, /Unresolved inference send/u);
  assert.equal(await countDelivery(run.target.state, admission.runId), 1);
  assert.equal(await countDelivery(run.target.state, b.runId), 1);

  const original = join(run.target.state, admission.runId);
  const retired = join(run.target.state, "retired-a");
  renameSync(original, retired);
  const missing = await run.launch(aArgs).done;
  assert.match(missing.stderr, /Reserved run store is missing/u);
  assert.equal(existsSync(original), false);
  const missingHistory = JSON.parse(
    (await run.launch(historyArgs(run.target.project)).done).stdout,
  );
  assert.equal(missingHistory.runs[0].status, "missing");
  assert.equal(missingHistory.latest, b.runId);
  assert.equal(missingHistory.runs[1].report, `${b.runId}/report.json`);
  mkdirSync(original);
  copyFileSync(
    join(run.target.state, b.runId, "workflow.sqlite"),
    join(original, "workflow.sqlite"),
  );
  const swapped = await run.launch(aArgs).done;
  assert.match(swapped.stderr, /Stored run does not match reserved start/u);
  assert.equal(run.provider.requests.length, 2);
  renameSync(original, join(run.target.state, "swapped-b"));
  renameSync(retired, original);
  assert.equal(await countDelivery(run.target.state, admission.runId), 1);
});

for (const boundary of ["reservation", "checkout", "intent", "admission"] as const) {
  test(`lost ${boundary} reply preserves one start identity and dispatch intent`, async (context) => {
    const temp = mkdtempSync(join(tmpdir(), "pi-start-kill-"));
    context.after(() => rmSync(temp, { recursive: true, force: true }));
    const marker = join(temp, "marker");
    writeFileSync(marker, boundary);
    const run = await budgetProject(context, {
      preload: new URL("./fixtures/pi-kill-start.js", import.meta.url),
      env: { PI_TEST_START_KILL: marker },
    });
    const args = startArgs(run.target, "reserved", 1);
    const interrupted = await run.launch(args).done;
    assert.notEqual(interrupted.code, 0);
    assert.equal(run.provider.requests.length, 0);
    const runId = readFileSync(marker, "utf8");
    assert.match(runId, /^[0-9a-f-]{36}$/u);
    const directory = join(run.target.state, runId);
    assert.equal(existsSync(directory), boundary !== "reservation");
    if (boundary === "reservation" || boundary === "checkout") {
      const retries = await Promise.all([run.launch(args).done, run.launch(args).done]);
      assert.ok(retries.every((result) => JSON.parse(result.stdout).runId === runId));
      assert.equal(run.provider.requests.length, 1);
    } else {
      const replay = reportOf((await run.launch(args).done).stdout);
      assert.equal(replay.runId, runId);
      assert.equal(replay.resumeRequired, true);
      assert.equal(replay.budget.reservations.length, 0);
      assert.equal(run.provider.requests.length, 0);
      const resumed = reportOf((await run.resume(runId).done).stdout);
      assert.equal(resumed.runId, runId);
      assert.equal(run.provider.requests.length, 1);
    }
    const after = reportOf((await run.launch(args).done).stdout);
    assert.equal(after.runId, runId);
    assert.equal(run.provider.requests.length, 1);
    assert.equal(
      readdirSync(run.target.state, { withFileTypes: true }).filter((entry) => entry.isDirectory())
        .length,
      1,
    );
    const history = JSON.parse((await run.launch(historyArgs(run.target.project)).done).stdout);
    assert.equal(history.latest, runId);
    assert.equal(history.runs.length, 1);
    assert.equal(history.runs[0].report, `${runId}/report.json`);
    assert.equal(await countDelivery(run.target.state, runId), 1);
    if (boundary === "checkout") {
      assert.ok(readdirSync(directory).some((name) => name.startsWith("candidate-admission-")));
    }
  });
}
