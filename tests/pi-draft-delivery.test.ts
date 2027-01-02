import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { git } from "../v2/candidate.js";
import { bugReport, example, requestProject } from "./fixtures/pi-request.js";
import { object } from "./fixtures/pi-script-input.js";

test("a reviewed private draft reaches independent checks and Review once on the original budget", async (t) => {
  const { project, env, stateDir, provider, source } = await requestProject(t);
  const entry = resolve("dist/v2/command.js");
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [entry, "start", ...args], {
      cwd: project,
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    return object(JSON.parse(stdout));
  };
  const question = await run("--request", `${bugReport} Use examples.`);
  const again = ["--continue-request", String(question.runId)];
  const stale = [...again, "--turn", String(question.token)];
  const draft = await run(...stale, "--answer", example);
  assert.equal(draft.status, "draft");
  const decision = [...again, "--turn", String(draft.token), "--approve"];
  await assert.rejects(run(...decision, "--answer", "Different request"));
  await assert.rejects(run(...stale, "--approve"));
  assert.deepEqual(await run(...again), draft);
  assert.equal(provider.arrivals.length, 6);
  const result = await run(...decision);
  assert.deepEqual(provider.errors, []);
  assert.equal(result.status, "accepted");
  assert.notEqual(result.runId, question.runId);
  const origin = object(result.draftSource);
  assert.equal(origin.runId, question.runId);
  assert.equal(origin.inheritedCount, 6);
  assert.equal(object(result.budget).settled, 12);
  assert.equal(object(result.budget).remaining, 2);
  const attempts = result.attempts;
  assert.ok(Array.isArray(attempts));
  const checks = object(attempts[0]).checks;
  assert.ok(Array.isArray(checks));
  assert.equal(object(checks[0]).outcome, "passed");
  assert.equal(object(checks[0]).expectedTests, 4);
  const patch = readFileSync(join(stateDir, String(result.runId), "candidate-a.patch"), "utf8");
  assert.match(patch, /Math.abs\(amount\)/u);
  assert.doesNotMatch(patch, /sdlc-draft-check|openspec|credentials/u);
  assert.match(readFileSync(source, "utf8"), /\.format\(amount\)/u);
  assert.equal(git(project, "status", "--porcelain"), "");
  assert.equal((await run(...again)).status, "approved");
  assert.deepEqual(await run(...decision), result);
  assert.equal(provider.arrivals.length, 12);
});
