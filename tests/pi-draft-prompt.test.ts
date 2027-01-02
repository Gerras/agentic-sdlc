import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../v2/candidate.js";
import { openCommand } from "./fixtures/pi-command.js";
import { bugReport, example, requestProject } from "./fixtures/pi-request.js";

const proceed = "\x1b[B\r";
const review = "\x1b[B\x1b[B\r";
test("a project without OpenSpec can decline the final decision then implement its saved draft", async (t) => {
  const { project, env, stateDir, provider } = await requestProject(t);
  git(project, "rm", "app/openspec/config.yaml", "sibling.ts");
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
  const draft = await openCommand(t, project, env, [
    ["Describe a new change", "\r"],
    ["What should change?", `${bugReport} Use examples.\r`],
    ["No OpenSpec root", proceed],
    ["Confirm local read-only planning", proceed],
    ["Answer sends feedback", proceed],
    ["Your example", `${example}\r`],
    ["Review implementation", review],
    ["Confirm isolated implementation", "\r"],
  ]);
  assert.equal(draft.code, 0, draft.stderr);
  assert.equal(draft.remaining, 0, draft.stdout);
  assert.equal(provider.arrivals.length, 6);
  assert.match(draft.stdout, /negativeZero/u);
  const id = /start --continue-request ([a-f0-9-]+)/u.exec(draft.stdout)?.[1];
  assert.ok(id);
  const result = await openCommand(
    t,
    project,
    env,
    [
      ["Review implementation", review],
      ["Confirm isolated implementation", proceed],
    ],
    ["--continue-request", id],
  );
  assert.deepEqual(provider.errors, []);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(result.remaining, 0);
  assert.match(result.stdout, /"status": "accepted"/u);
  assert.match(result.stderr, /implementer tool edit: completed/u);
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /synthetic-key|credentials\.ts|pending\.token/u,
  );
  const patch = /"patch": "([a-f0-9-]+\/candidate-a.patch)"/u.exec(result.stdout)?.[1];
  assert.ok(patch);
  assert.match(readFileSync(join(stateDir, patch), "utf8"), /Math\.abs/u);
  assert.equal(provider.arrivals.length, 12);
  assert.equal(git(project, "status", "--porcelain"), "");
});
