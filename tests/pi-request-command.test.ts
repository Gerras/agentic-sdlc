import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { git } from "../v2/candidate.js";
import { bugReport, example, requestProject } from "./fixtures/pi-request.js";
import { object } from "./fixtures/pi-script-input.js";

const entry = resolve("dist/v2/command.js");

test("the unattended command returns a resumable question and a private draft without delivery", async (t) => {
  const { project, env, stateDir, provider } = await requestProject(t);
  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, [entry, "start", ...args], {
      cwd: project,
      env: { ...process.env, ...env },
      windowsHide: true,
    });
  const args = ["--request", bugReport, "--request-key", "bug", "--max-submissions", "6"];
  await assert.rejects(run(...args, "--request", "again"));
  await assert.rejects(run(...args, "--change", "other"));
  assert.equal(existsSync(stateDir), false);
  const first = await run(...args);
  assert.equal((await run(...args)).stdout, first.stdout);
  const question = object(JSON.parse(first.stdout));
  assert.equal(question.status, "question");
  assert.match(String(object(question.response).question), /actual and expected/u);
  const inspect = ["--continue-request", String(question.runId)];
  assert.equal((await run(...inspect)).stdout, first.stdout);
  await assert.rejects(run(...inspect, "--answer", example));
  assert.equal(provider.arrivals.length, 3);
  const result = await run(...inspect, "--turn", String(question.token), "--answer", example);
  const draft = object(JSON.parse(result.stdout));
  assert.equal(draft.status, "draft");
  assert.equal(draft.token, undefined);
  assert.equal(existsSync(join(stateDir, String(draft.draft), "proposal.md")), true);
  assert.doesNotMatch(
    first.stdout + result.stdout,
    /synthetic-key|formatAmount|Negative values look wrong|It shows/u,
  );
  assert.equal((await run(...inspect)).stdout, result.stdout);
  assert.equal(provider.arrivals.length, 6);
  assert.equal(git(project, "status", "--porcelain"), "");
});
