import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { git } from "../v2/candidate.js";
import { openCommand } from "./fixtures/pi-command.js";
import { createProject, writeFixture } from "./fixtures/project.js";

const proceed = "\x1b[B\r";

/** Shares a committed, no-OpenSpec formatter across the paid and subscription rehearsals. */
function currencyProject(t: TestContext) {
  const project = createProject(t);
  const home = createProject(t);
  const state = createProject(t);
  writeFixture(project, {
    "app/src/type.ts": "export type Amount = number | null;",
    "app/src/amount.ts": [
      'import type { Amount } from "./type";',
      'const cad = new Intl.NumberFormat("en-CA",{style:"currency",currency:"CAD"});',
      "export function formatAmount(value?:Amount) {",
      '  return value == null ? "—" : cad.format(value/100);',
      "}",
    ].join("\n"),
  });
  git(project, "init", "-q");
  git(project, "add", "-A");
  git(
    project,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "Canadian cents",
  );
  return { project, home, state };
}

test("controlled paid-route prompts preserve the model and charge discovery against delivery", async (t) => {
  const { project, home, state } = currencyProject(t);
  const result = await openCommand(
    t,
    project,
    {
      HOME: home,
      USERPROFILE: home,
      PI_TEST_OPERATOR_HOME: home,
      AGENTIC_SDLC_STATE_DIR: state,
      PI_TEST_HOSTED_SSE: "1",
    },
    [
      ["Describe a new change", "\r"],
      [
        "What should change?",
        "Canadian cents should show $0.00 for -0. Preserve genuine negatives and missing values.\r",
      ],
      ["No OpenSpec root", proceed],
      ["Choose a Pi model", proceed],
      ["API key for openai", "sk-private-marker\r"],
      ["Confirm hosted read-only planning", proceed],
      ["Review implementation", "\x1b[B\x1b[B\r"],
      ["Confirm isolated implementation", proceed],
    ],
  );
  assert.equal(result.remaining, 0, result.stdout + result.stderr);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /paid API key .*up to 12 more submissions/u);
  assert.match(result.stdout, /"status": "accepted"/u);
  assert.match(result.stdout, /"settled": 8/u);
  assert.doesNotMatch(result.stdout + result.stderr, /sk-private-marker|auth\.json/u);
  const patch = /"patch": "([a-f0-9-]+\/candidate-a.patch)"/u.exec(result.stdout)?.[1];
  assert.ok(patch);
  assert.match(readFileSync(join(state, patch), "utf8"), /format\(value === 0/u);
  assert.equal(git(project, "status", "--porcelain"), "");
});

test("ChatGPT draft retains plan billing through approval and delivery after switching defaults", async (t) => {
  const { project, home, state } = currencyProject(t);
  const profile = join(home, ".agentic-sdlc", "pi");
  const marker = join(home, "arrivals");
  const env = {
    HOME: home,
    USERPROFILE: home,
    PI_TEST_OPERATOR_HOME: home,
    AGENTIC_SDLC_STATE_DIR: state,
    PI_TEST_HOSTED_SSE: "1",
    PI_TEST_PLAN_MARKER: marker,
    OPENAI_API_KEY: "sk-forbidden",
  };
  const lifetimeMs = 60 * 60 * 1000;
  const credential = {
    type: "oauth",
    access: "subscription-marker",
    refresh: "refresh-marker",
    expires: Date.now() + lifetimeMs,
    scopes: ["chatgpt.tokens.use.direct"],
    clientId: "synthetic",
  };
  const savedPlan = JSON.stringify({ openai: credential });
  const apiKey = JSON.stringify({ openai: { type: "api_key", key: "sk-forbidden" } });
  const settings = (model: string) =>
    JSON.stringify({ defaultProvider: "openai", defaultModel: model });
  writeFixture(profile, {
    "settings.json": settings("gpt-6.2-sol"),
    "auth.json": apiKey,
    "chatgpt.json": savedPlan,
  });
  const saved = await openCommand(
    t,
    project,
    env,
    [
      ["No OpenSpec root", proceed],
      ["Confirm hosted read-only planning", proceed],
      ["Review implementation", "\r"],
    ],
    [
      "--request",
      "Canadian cents should show $0.00 for -0. Preserve genuine negatives and missing values.",
    ],
  );
  assert.equal(saved.code, 0, saved.stderr + saved.stdout);
  assert.match(saved.stdout, /ChatGPT plan .*no API key fallback/u);
  const id = /start --continue-request ([a-f0-9-]+)/u.exec(saved.stdout)?.[1];
  assert.ok(id);
  const approve = (retrieve = false) =>
    openCommand(
      t,
      project,
      env,
      [
        ["Review implementation", retrieve ? proceed : "\x1b[B\x1b[B\r"],
        ["Confirm isolated implementation", proceed],
      ],
      ["--continue-request", id],
    );
  writeFixture(profile, { "settings.json": settings("gpt-5.4-mini"), "chatgpt.json": apiKey });
  const refused = await approve();
  assert.equal(refused.code, 1, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /Check ChatGPT plan access/u);
  assert.equal(readFileSync(marker, "utf8"), "post\n".repeat(2));
  writeFixture(profile, { "chatgpt.json": savedPlan });
  const delivered = await approve();
  assert.equal(delivered.code, 0, delivered.stdout + delivered.stderr);
  assert.match(delivered.stdout, /ChatGPT plan .*up to 12 more submissions/u);
  assert.match(delivered.stdout, /"status": "accepted"/u);
  assert.match(delivered.stdout, /"settled": 8/u);
  const patch = /"patch": "([a-f0-9-]+\/candidate-a.patch)"/u.exec(delivered.stdout)?.[1];
  assert.ok(patch);
  assert.match(readFileSync(join(state, patch), "utf8"), /format\(value === 0/u);
  const replay = await approve(true);
  assert.equal(replay.remaining, 0, replay.stdout);
  assert.equal(replay.code, 0, replay.stdout + replay.stderr);
  assert.ok(replay.stdout.includes(patch), replay.stdout);
  for (const result of [saved, refused, delivered, replay]) {
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /subscription-marker|refresh-marker|sk-forbidden|paid API key/u,
    );
  }
  assert.equal(readFileSync(marker, "utf8"), "post\n".repeat(8));
  assert.equal(git(project, "status", "--porcelain"), "");
});
