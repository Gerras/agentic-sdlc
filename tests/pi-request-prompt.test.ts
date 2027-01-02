import assert from "node:assert/strict";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../v2/candidate.js";
import { openCommand } from "./fixtures/pi-command.js";
import { bugReport, example, requestProject } from "./fixtures/pi-request.js";
import { amountQuestion } from "./fixtures/pi-script-request.js";
import { createProject } from "./fixtures/project.js";

const proceed = "\x1b[B\r";
test("the Pi picker clarifies an ambiguous request and saves a read-only draft", async (t) => {
  const { project, env, provider, stateDir } = await requestProject(t);
  const saved = await openCommand(t, project, env, [
    ["Describe a new change", "\r"],
    ["What should change?", `${bugReport}\r`],
    ["Confirm local read-only planning", proceed],
    ["Answer sends feedback", "\r"],
  ]);
  assert.equal(saved.code, 0, saved.stderr);
  assert.equal(saved.remaining, 0, saved.stdout);
  const question = "Pi asks | " + amountQuestion;
  assert.ok(saved.stdout.replace(/\s+/gu, " ").includes(question), saved.stdout);
  assert.ok(!saved.stdout.includes(question), "A long question should wrap across lines");
  const id = /start --continue-request ([a-f0-9-]+)/u.exec(saved.stdout)?.[1];
  assert.ok(id);
  assert.equal(provider.arrivals.length, 3);

  const result = await openCommand(
    t,
    project,
    env,
    [
      ["Answer sends feedback", proceed],
      ["Your example", `${example}\r`],
      ["Revise sends feedback", "\r"],
    ],
    ["--continue-request", id],
  );
  assert.deepEqual(provider.errors, []);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.remaining, 0, result.stdout);
  const visible = result.stdout.replace(/\s+/gu, " ");
  assert.ok(visible.includes(question), result.stdout);
  assert.match(result.stdout, /Normalize signed zero/u);
  assert.match(result.stdout, /Evidence .*app\/src\/amount.ts/u);
  assert.match(visible, /missing values blank/u);
  assert.match(result.stdout, /start --continue-request [0-9a-f-]+/u);
  assert.match(result.stderr, /planner tool find: completed/u);
  assert.match(result.stderr, /planner tool read: completed/u);
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic-key|[0-9a-f]{64}|formatAmount/u);
  assert.ok(existsSync(stateDir));
  assert.equal(provider.arrivals.length, 6);
  assert.equal(git(project, "status", "--porcelain"), "");
  assert.equal(existsSync(join(project, "app/openspec/changes")), false);
});

test("without a root the operator can decline private setup before auth or admission", async (t) => {
  const { project, env, provider, stateDir } = await requestProject(t);
  git(project, "rm", "app/openspec/config.yaml");
  git(
    project,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "No OpenSpec",
  );
  const result = await openCommand(t, project, env, [
    ["Describe a new change", "\r"],
    ["What should change?", `${bugReport}\r`],
    ["No OpenSpec root", "\r"],
  ]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.remaining, 0, result.stdout);
  assert.doesNotMatch(result.stdout, /Choose a Pi model|Confirm local/u);
  assert.equal(provider.arrivals.length, 0);
  assert.equal(existsSync(stateDir), false);
  assert.equal(git(project, "status", "--porcelain"), "");
});

test("a saved hosted draft can be inspected without its key and revised only on the original route", async (t) => {
  const { project, stateDir, provider } = await requestProject(t);
  const home = createProject(t);
  const env = {
    HOME: home,
    USERPROFILE: home,
    PI_TEST_OPERATOR_HOME: home,
    PI_TEST_HOSTED_SSE: "1",
    AGENTIC_SDLC_STATE_DIR: stateDir,
  };
  const saved = await openCommand(t, project, env, [
    ["Describe a new change", "\r"],
    ["What should change?", "Fix -$0.00 rounded amounts.\r"],
    ["Choose a Pi model", "\r"],
    ["API key for xai", "xai-private-marker\r"],
    ["Confirm hosted read-only planning", proceed],
    ["Revise sends feedback", "\r"],
  ]);
  assert.equal(saved.code, 0, saved.stderr + saved.stdout);
  const id = /start --continue-request ([a-f0-9-]+)/u.exec(saved.stdout)?.[1];
  assert.ok(id);
  const key = join(home, ".agentic-sdlc/pi/auth.json");
  const original = `${key}.original`;
  renameSync(key, original);
  const revise = () =>
    openCommand(
      t,
      project,
      env,
      [
        ["Revise sends feedback", proceed],
        ["What should Pi revise?", "Please also cover missing amounts.\r"],
        ["Revise sends feedback", "\r"],
      ],
      ["--continue-request", id],
    );
  const blocked = await revise();
  assert.equal(blocked.code, 1, blocked.stdout);
  assert.match(blocked.stdout, /Normalize signed zero.*\n/u);
  assert.match(blocked.stderr, /stored API key/u);
  assert.doesNotMatch(blocked.stderr, /Role planner/u);
  renameSync(original, key);
  const final = await revise();
  assert.equal(final.code, 0, final.stderr);
  assert.equal(final.remaining, 0, final.stdout);
  assert.match(final.stdout, /Normalize signed zero and cover missing amounts/u);
  assert.match(final.stdout, /10 submissions left/u);
  assert.doesNotMatch(saved.stdout + final.stdout + final.stderr, /private-marker|[a-f0-9]{64}/u);
  assert.equal(provider.arrivals.length, 0);
  assert.equal(git(project, "status", "--porcelain"), "");
});
