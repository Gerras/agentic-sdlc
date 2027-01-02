import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openCommand } from "./fixtures/pi-command.js";
import { requestProject } from "./fixtures/pi-request.js";
import { createProject } from "./fixtures/project.js";

const planChoice = "\x1b[B\x1b[B\r";
const request = ["--request", "Can you fix the negative amounts?"];

test("first ChatGPT login is optional and remembers only a confirmed subscription model", async (t) => {
  const home = createProject(t);
  const { project, stateDir } = await requestProject(t);
  const env = {
    HOME: home,
    USERPROFILE: home,
    PI_TEST_OPERATOR_HOME: home,
    PI_TEST_PLAN_SETUP: "1",
    OPENAI_API_KEY: "sk-private-marker",
    AGENTIC_SDLC_STATE_DIR: stateDir,
    PI_OAUTH_CALLBACK_HOST: "127.0.0.1",
  };
  const file = join(home, ".agentic-sdlc", "pi", "chatgpt.json");
  const cancel = await openCommand(
    t,
    project,
    env,
    [
      ["Choose a Pi model", planChoice],
      ["Waiting for ChatGPT", "\x1b"],
    ],
    request,
  );
  assert.equal(cancel.remaining, 0, cancel.stdout);
  assert.equal(cancel.code, 0);
  assert.doesNotMatch(cancel.stdout, /API key for|Confirm hosted/u);
  if (existsSync(file)) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /subscription-marker/u);
  }
  const first = await openCommand(
    t,
    project,
    env,
    [
      ["Choose a Pi model", planChoice],
      [
        "Waiting for ChatGPT",
        (diagnostics) => {
          const link = diagnostics.match(/https:\/\/auth\.openai\.com\/[^\s]+/u)?.[0];
          if (!link) {
            return "\x1b";
          }
          const state = new URL(link).searchParams.get("state");
          return `http://127.0.0.1:1455/auth/callback?state=${state}&client_id=synthetic&code=synthetic-code\r`;
        },
      ],
      ["ChatGPT plan | Select", "\r"],
      ["Confirm hosted read-only planning", "\r"],
    ],
    request,
  );
  assert.equal(first.remaining, 0, first.stdout);
  assert.equal(first.code, 0);
  assert.match(first.stdout, /openai\/gpt-6.2-sol .*ChatGPT plan .*no API key fallback/u);
  assert.doesNotMatch(
    first.stdout + first.stderr,
    /synthetic-code|subscription-marker|sk-private-marker|refresh-marker/u,
  );
  assert.match(readFileSync(file, "utf8"), /subscription-marker/u);
  const second = await requestProject(t);
  const next = await openCommand(
    t,
    second.project,
    env,
    [["Confirm hosted read-only planning", "\r"]],
    request,
  );
  assert.equal(next.code, 0, next.stdout);
  assert.equal(next.remaining, 0);
  assert.doesNotMatch(
    next.stdout + next.stderr,
    /Choose a Pi model|auth\.openai\.com|API key for/u,
  );
  assert.match(next.stdout, /ChatGPT plan/u);
  assert.equal(existsSync(stateDir), false);
});
