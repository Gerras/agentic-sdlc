import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import { openCommand } from "./fixtures/pi-command.js";
import { change, fixture } from "./fixtures/pi-project.js";
import { createProject } from "./fixtures/project.js";

const entry = resolve("dist/v2/command.js");
const commandTimeoutMs = 60_000;

/** Exercises the compiled package command in an adopting directory with no model settings. */
function launch(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [entry, "start", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: commandTimeoutMs,
    env: { ...process.env, AGENTIC_SDLC_PI_PROFILE: "", AGENTIC_SDLC_PI_MODEL: "" },
  });
}

test("start finds the enclosing committed OpenSpec project and forwards task inspection", (t) => {
  const source = fixture(t, "approve");
  const project = createProject(t);
  const root = join(project, "apps", "store");
  cpSync(join(source.project, "openspec"), join(root, "openspec"), { recursive: true });
  cpSync(join(source.project, "checks"), join(project, "checks"), { recursive: true });
  cpSync(join(source.project, "src"), join(project, "src"), { recursive: true });
  cpSync(join(root, "openspec"), join(project, "other", "openspec"), { recursive: true });
  const options = { cwd: project, windowsHide: true, encoding: "utf8" } as const;
  execFileSync("git", ["init", "-q"], options);
  execFileSync("git", ["-c", "core.autocrlf=false", "add", "."], options);
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "adopter",
      "--no-gpg-sign",
    ],
    options,
  );
  const base = execFileSync("git", ["rev-parse", "HEAD"], options).trim();
  writeFileSync(join(root, "openspec", "changes", change, "tasks.md"), "local edits");
  const before = execFileSync("git", ["status", "--porcelain"], options);
  const ambiguous = launch(project);
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /configured projects/u);
  const list = launch(root);
  assert.equal(list.status, 0, list.stderr);
  const summary: unknown = JSON.parse(list.stdout);
  assert.deepEqual(summary, {
    repository: basename(project),
    specRoot: "apps/store/openspec",
    base,
    changes: [{ name: change, totalTasks: 1, completedTasks: 0 }],
  });
  const tasks = launch(
    project,
    "--spec-root",
    "apps/store/openspec",
    "--list-tasks",
    "--change",
    change,
  );
  assert.equal(tasks.status, 0, tasks.stderr);
  assert.match(tasks.stdout, /"eligible": true/u);
  assert.equal(execFileSync("git", ["status", "--porcelain"], options), before);
});

test("Enter inspects a change and Escape dismisses without a model or admission", async (t) => {
  const { project, state } = fixture(t, "approve");
  for (const key of ["\x1b", "\r"]) {
    const {
      code,
      stdout: output,
      stderr: diagnostic,
    } = await openCommand(t, project, { AGENTIC_SDLC_STATE_DIR: state }, [
      ["Enter inspects", key],
      ["Enter reviews", "\x1b"],
    ]);
    assert.equal(code, 0, diagnostic);
    assert.match(output, /fix-quantity/u);
    assert.match(output, /read-only/u);
    assert.doesNotMatch(diagnostic, /Run admitted/u);
    assert.equal(output.includes("eligible | Render stored zero"), key === "\r");
  }
});

test("installed help gives a usable entry point from an adopter without a harness package", (t) => {
  const result = launch(createProject(t), "--help");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /agentic-sdlc start in your project/u);
  assert.match(result.stdout, /AGENTIC_SDLC_STATE_DIR/u);
  const resume =
    "agentic-sdlc start --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir EXTERNAL_RUN_STATE";
  const lines = result.stdout.split(/\r?\n/u);
  assert.ok(lines.includes(resume));
  assert.ok(lines.includes(`${resume} --decision "<pending-token>"`));
  assert.doesNotMatch(result.stdout, /node --run/u);
});
