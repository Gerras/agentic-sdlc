import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../v2/candidate.js";
import { openCommand } from "./fixtures/pi-command.js";
import { createProject, writeFixture } from "./fixtures/project.js";

const proceed = "\x1b[B\r";

test("controlled paid-route prompts preserve the model and charge discovery against delivery", async (t) => {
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
