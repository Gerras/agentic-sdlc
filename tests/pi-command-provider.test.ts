import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openCommand } from "./fixtures/pi-command.js";
import { fixture } from "./fixtures/pi-project.js";
import { createProject } from "./fixtures/project.js";

const confirm = "Confirm hosted delivery";

test("installed picker remembers the provider across repositories and requires explicit paid consent", async (t) => {
  const home = createProject(t);
  const directory = join(home, ".agentic-sdlc", "pi");
  const launch = async (actions: [string, string][]) => {
    const { project, state } = fixture(t, "approve");
    const result = await openCommand(
      t,
      project,
      {
        HOME: home,
        USERPROFILE: home,
        PI_TEST_OPERATOR_HOME: home,
        AGENTIC_SDLC_STATE_DIR: state,
      },
      [["Enter inspects", "\r"], ["Enter reviews 1.1", "\r"], ...actions],
    );
    assert.equal(result.remaining, 0, result.stdout);
    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /xai-private-marker|sk-private-marker|Run admitted/u,
    );
    assert.equal(existsSync(state), false);
    assert.equal(existsSync(join(project, ".agentic-sdlc")), false);
    return result.stdout;
  };
  await launch([
    ["Choose a Pi model", "\r"],
    ["API key for xai", "\x1b"],
  ]);
  assert.equal(existsSync(join(directory, "auth.json")), false);
  const first = await launch([
    ["Choose a Pi model", "\r"],
    ["API key for xai", "\x1b[200~xai-private-marker\x1b[201~\r"],
    [confirm, "\r"],
  ]);
  assert.match(first, /xai\/grok-4.3 .*API key, paid usage .*64 submissions/u);
  const next = await launch([
    [confirm, "\x1b[B\x1b[B\r"],
    ["Choose a Pi model", "\x1b[B\r"],
    ["API key for openai", "sk-private-marker\r"],
    [confirm, "\r"],
  ]);
  assert.match(next, /openai\/gpt-5.4-mini .*API key, paid usage/u);
  const reused = await launch([[confirm, "\r"]]);
  assert.match(reused, /openai\/gpt-5.4-mini/u);
  assert.doesNotMatch(reused, /Choose a Pi model|API key for/u);
  assert.doesNotMatch(readFileSync(join(directory, "settings.json"), "utf8"), /private-marker/u);
});
