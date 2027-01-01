import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openCommand } from "./fixtures/pi-command.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("change inspection lists original run order without reading private reports or dispatching", async (t) => {
  const run = await recoveryProject(t, "approve");
  const { project, state } = run.target;
  const args = ["--project", project, "--change", change, "--await-plan-approval"];
  const first = reportOf((await run.launch(args).done).stdout);
  const latest = reportOf((await run.launch(args).done).stdout);
  assert.ok(first.pending && latest.pending);
  writeFileSync(first.reportPath, "PRIVATE_MARKER");
  const result = await openCommand(t, project, { AGENTIC_SDLC_STATE_DIR: state }, [
    ["Enter inspects", "\r"],
    ["Enter reviews Report", "\r"],
  ]);
  assert.equal(result.remaining, 0);
  assert.ok(result.stdout.includes(`"runId": "${first.runId}"`));
  assert.equal(result.code, 0, result.stderr);
  const a = result.stdout.indexOf(`${first.runId}/report.json`);
  const b = result.stdout.indexOf(`${latest.runId}/report.json`);
  assert.ok(a >= 0 && b > a, result.stdout);
  assert.match(result.stdout, /waiting .*latest/u);
  assert.ok(!result.stdout.includes(first.pending.token));
  assert.ok(!result.stdout.includes(state));
  assert.doesNotMatch(result.stdout, /PRIVATE_MARKER/u);
  assert.equal(readFileSync(first.reportPath, "utf8"), "PRIVATE_MARKER");
  const before = readFileSync(latest.reportPath);
  const other = await openCommand(t, project, { AGENTIC_SDLC_STATE_DIR: state }, [
    ["Enter inspects", "\r"],
    ["Enter reviews Report", "\x1b[B\r"],
  ]);
  assert.equal(other.code, 0, other.stderr);
  assert.ok(other.stdout.includes(`"runId": "${latest.runId}"`));
  assert.ok(!other.stdout.includes(latest.pending.token));
  assert.deepEqual(readFileSync(latest.reportPath), before);
  assert.equal(run.provider.arrivals.length, 4);
});

test("an in-project state setting cannot open a catalog during inspection", async (t) => {
  const run = await recoveryProject(t, "approve");
  const state = join(run.target.project, "attempted-state");
  const view = await openCommand(t, run.target.project, { AGENTIC_SDLC_STATE_DIR: state }, [
    ["Enter inspects", "\r"],
  ]);
  assert.equal(view.code, 1);
  assert.match(view.stderr, /AGENTIC_SDLC_STATE_DIR outside the project/u);
  assert.equal(existsSync(state), false);
  assert.equal(run.provider.arrivals.length, 0);
});
