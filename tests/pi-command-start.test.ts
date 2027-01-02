import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../v2/candidate.js";
import { openCommand } from "./fixtures/pi-command.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject } from "./fixtures/pi-recovery.js";

const confirm = "\x1b[B\r";

/** Creates a fresh adopter revision without relying on machine Git configuration. */
function commit(project: string) {
  git(
    project,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "adopter",
  );
}

/** Supplies only local settings and one operator action at each actual Pi prompt. */
function select(
  t: Parameters<typeof openCommand>[0],
  target: Awaited<ReturnType<typeof recoveryProject>>["target"],
  action: string | (() => string),
  cwd = target.project,
) {
  return openCommand(
    t,
    cwd,
    {
      AGENTIC_SDLC_STATE_DIR: target.state,
      AGENTIC_SDLC_PI_PROFILE: target.profile,
      AGENTIC_SDLC_PI_MODEL: "qualification/controlled",
    },
    [
      ["Enter inspects", "\r"],
      ["Enter reviews", "\r"],
      ["Confirm local delivery", action],
    ],
  );
}

test("bare start runs a confirmed task under a nested root with progress and a reviewable patch", async (t) => {
  const { target, provider } = await recoveryProject(t, "approve");
  const { project, state } = target;
  const nested = join(project, "apps", "store");
  mkdirSync(nested, { recursive: true });
  renameSync(join(project, "openspec"), join(nested, "openspec"));
  const changes = join(nested, "openspec", "changes");
  cpSync(join(changes, change), join(changes, "other-change"), { recursive: true });
  git(project, "add", "-A");
  commit(project);
  const { code, stdout, stderr, remaining } = await select(t, target, confirm, nested);
  assert.equal(remaining, 0, stdout);
  assert.equal(code, 0, stderr);
  assert.match(stdout, /apps\/store\/openspec/u);
  assert.match(stdout, /fix-quantity/u);
  assert.match(stdout, /other-change/u);
  assert.match(stdout, /qualification\/controlled .*64 submissions/u);
  assert.match(stdout, /"status": "accepted"/u);
  assert.match(stderr, /\[pi\].*Implement/u);
  assert.match(stderr, /\[pi\].*quantity/u);
  assert.match(stderr, /\[pi\].*Review/u);
  const id = stdout.match(/"runId": "([a-f0-9-]+)"/u)?.[1];
  assert.ok(id);
  assert.ok(existsSync(join(state, id, "report.json")));
  assert.match(readFileSync(join(state, id, "candidate-a.patch"), "utf8"), /src\/quantity.mjs/u);
  for (const secret of [state, project, target.profile, "synthetic-key"]) {
    assert.ok(!(stdout + stderr).includes(secret));
  }
  assert.equal(git(project, "status", "--porcelain"), "");
  assert.equal(provider.arrivals.length, 6);
});

test("confirmation defaults to cancel and rejects a moved HEAD or changed Pi route before admission", async (t) => {
  const { target, provider } = await recoveryProject(t, "approve");
  const cancelled = await select(t, target, "\r");
  assert.equal(cancelled.code, 0, cancelled.stderr);
  assert.equal(cancelled.remaining, 0);
  const moved = await select(t, target, () => {
    commit(target.project);
    return confirm;
  });
  assert.equal(moved.code, 1);
  assert.match(moved.stderr, /Selected revision changed/u);
  const changed = await select(t, target, () => {
    const file = join(target.profile, "models.json");
    writeFileSync(file, readFileSync(file, "utf8").replace(provider.url, "http://127.0.0.1:1/v1"));
    return confirm;
  });
  assert.equal(changed.code, 1);
  assert.match(changed.stderr, /Pi initialization failed/u);
  assert.equal(existsSync(target.state), false);
  assert.equal(provider.arrivals.length, 0);
});

test("a project profile cannot authorize a start and completed work needs no profile", async (t) => {
  const { target, provider } = await recoveryProject(t, "approve");
  const { project, state } = target;
  const refused = await select(t, { ...target, profile: project }, confirm);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /external Pi profile/u);
  const file = join(project, "openspec", "changes", change, "tasks.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("[ ]", "[x]"));
  git(project, "add", "-A");
  commit(project);
  const blocked = await select(t, { ...target, profile: project }, confirm);
  assert.equal(blocked.code, 0, blocked.stderr);
  assert.match(blocked.stdout, /No eligible tasks/u);
  assert.equal(provider.arrivals.length, 0);
  assert.equal(existsSync(state), false);
});
