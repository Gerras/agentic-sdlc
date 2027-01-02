import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { history } from "../v2/run-history.js";
import { openCommand } from "./fixtures/pi-command.js";
import { change } from "./fixtures/pi-project.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

const next = "\x1b[B\r";

test("an older pause resumes under its own UUID and budget while the latest report stays intact", async (t) => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let count = 0;
  const run = await recoveryProject(t, "approve", async () => {
    count++;
    if (count === 4) {
      reached.resolve();
      await release.promise;
    }
  });
  const { project, state, profile } = run.target;
  const active = run.launch([
    "--project",
    project,
    "--change",
    change,
    "--controls",
    "--max-submissions",
    "8",
  ]);
  await event(reached.promise);
  active.input("pause\n");
  const stopped = await event(active.done);
  release.resolve();
  const a = reportOf(stopped.stdout);
  assert.equal(a.status, "paused");
  assert.equal(a.budget.held, 1);
  // Each controlled endpoint enforces a single run's exact Plan binding.
  const newer = await recoveryProject(t, "approve");
  const second = await newer.launch(["--project", project, "--change", change], false, state).done;
  assert.equal(second.code, 0, second.stderr);
  const b = reportOf(second.stdout);
  assert.equal(b.status, "accepted");
  const original = readFileSync(b.reportPath);
  const first = readFileSync(a.reportPath);
  const env = {
    AGENTIC_SDLC_STATE_DIR: state,
    AGENTIC_SDLC_PI_PROFILE: profile,
    AGENTIC_SDLC_PI_MODEL: "qualification/controlled",
  };
  const dismiss = await openCommand(t, project, env, [
    ["Enter inspects", "\r"],
    ["Enter reviews 1.1", next],
    ["Resume paused run", "\r"],
  ]);
  assert.equal(dismiss.code, 0, dismiss.stderr);
  assert.equal(dismiss.remaining, 0);
  assert.match(dismiss.stdout, /4 submissions left .*1 held/u);
  assert.deepEqual(readFileSync(a.reportPath), first);
  const latest = await openCommand(t, project, env, [
    ["Enter inspects", "\r"],
    ["Enter reviews 1.1", "\x1b[B\x1b[B\r"],
  ]);
  assert.equal(latest.code, 0, latest.stderr);
  assert.ok(latest.stdout.includes(`"runId": "${b.runId}"`));
  assert.match(latest.stdout, /"status": "accepted"/u);
  const wrongRoute = await openCommand(
    t,
    project,
    { ...env, AGENTIC_SDLC_PI_PROFILE: newer.target.profile },
    [
      ["Enter inspects", "\r"],
      ["Enter reviews 1.1", next],
    ],
  );
  assert.equal(wrongRoute.code, 1);
  assert.match(wrongRoute.stderr, /external Pi profile/u);
  assert.equal(count, 4);
  assert.equal(newer.provider.arrivals.length, 6);
  const resumed = await openCommand(t, project, env, [
    ["Enter inspects", "\r"],
    ["Enter reviews 1.1", next],
    ["Resume paused run", next],
  ]);
  assert.equal(resumed.remaining, 0, resumed.stdout);
  assert.equal(resumed.code, 0, resumed.stderr);
  const accepted = reportOf(readFileSync(a.reportPath, "utf8"));
  assert.equal(accepted.runId, a.runId);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.budget.maximumSubmissions, 8);
  assert.equal(accepted.budget.held, 1);
  assert.equal(accepted.budget.remaining, 0);
  assert.equal(count, 8);
  assert.equal(newer.provider.arrivals.length, 6);
  const current = await history(state, project, "openspec", change);
  assert.deepEqual(
    current.runs.map((entry) => entry.runId),
    [a.runId, b.runId],
  );
  assert.equal(current.latest, b.runId);
  assert.deepEqual(readFileSync(b.reportPath), original);
});

test("resuming a stale picker selection cannot act on a later checkpoint or approve a gate", async (t) => {
  const run = await recoveryProject(t, "approve");
  const { project, state, profile } = run.target;
  const first = await run.launch([
    "--project",
    project,
    "--change",
    change,
    "--await-plan-approval",
  ]).done;
  const waiting = reportOf(first.stdout);
  assert.ok(waiting.pending);
  const { runId } = waiting;
  const pause = run.launch(["--resume", runId, "--controls"]);
  pause.input("pause\n");
  assert.equal(reportOf((await pause.done).stdout).status, "paused");
  const timeoutMs = 30_000;
  const stale = await openCommand(
    t,
    project,
    {
      AGENTIC_SDLC_STATE_DIR: state,
      AGENTIC_SDLC_PI_PROFILE: profile,
      AGENTIC_SDLC_PI_MODEL: "qualification/controlled",
    },
    [
      ["Enter inspects", "\r"],
      ["Enter reviews 1.1", next],
      [
        "Resume paused run",
        () => {
          // A second owner lifts the pause and returns to the original Plan decision.
          const other = spawnSync(
            process.execPath,
            ["--run", "start", "--", "--resume", runId, "--state-dir", state],
            { encoding: "utf8", windowsHide: true, timeout: timeoutMs },
          );
          assert.equal(reportOf(other.stdout).status, "waiting", other.stderr);
          return next;
        },
      ],
    ],
  );
  assert.equal(stale.code, 1);
  assert.match(stale.stderr, /selected pause changed/u);
  const current = reportOf(readFileSync(waiting.reportPath, "utf8"));
  assert.deepEqual(current.pending, waiting.pending);
  assert.deepEqual(current.decisions, []);
  assert.equal(run.provider.arrivals.length, 2);
});
