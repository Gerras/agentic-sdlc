import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { captureStartInputs } from "../src/controller/runs/manifest.js";
import { captureGitBase } from "../src/controller/runs/manifest-base.js";
import { change, createProject, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";

const mappings = { "1.1": taskOne, "1.2": taskTwo };

function fixtureGit(project: string) {
  return (...args: string[]) =>
    execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: project,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
}

function commitFixture(git: ReturnType<typeof fixtureGit>) {
  git(
    "-c",
    "user.name=Harness test",
    "-c",
    "user.email=harness@example.invalid",
    "commit",
    "--quiet",
    "--no-gpg-sign",
    "-m",
    "Fixture base",
  );
}

test("pins the Git revision and scoped tracked work without copying local source or credentials", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  seedExisting(specRoot, tasksDocument(mappings, false));
  const git = fixtureGit(project);
  git("init", "--quiet");
  writeFixture(project, {
    "tracked.ts": "export const version = 1;\n",
    "deleted.ts": "export const old = true;\n",
    ".env": "TOKEN=committed-fixture-placeholder\n",
  });
  git("add", ".");
  git("add", "-f", ".env");
  commitFixture(git);
  const head = git("rev-parse", "HEAD").trim();

  writeFixture(project, {
    "tracked.ts": "export const version = 2;\n",
    "staged.ts": "export const added = true;\n",
    "unrelated.ts": "export const unrelated = true;\n",
    ".env": "TOKEN=uncommitted-fixture-marker\n",
  });
  unlinkSync(join(project, "deleted.ts"));
  git("add", "staged.ts");
  writeFixture(specRoot, { [`changes/${change}/runs/.ledger`]: "Ignored ledger receipt\n" });
  git("add", "-f", `openspec/changes/${change}/runs/.ledger`);
  const before = git("status", "--porcelain");
  const target = { project, specRoot, change };
  const first = await captureStartInputs(target);
  assert.equal(git("status", "--porcelain"), before);
  assert.equal(first.manifest.base.kind, "git");
  assert.equal(first.manifest.base.revision, head);
  assert.deepEqual(
    first.manifest.base.trackedChanges.map(({ path, change }) => [path, change]),
    [
      ["deleted.ts", "deleted"],
      ["staged.ts", "present"],
      ["tracked.ts", "present"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(first.manifest), /TOKEN=|export const version|unrelated\.ts/);
  writeFixture(project, { "tracked.ts": "export const version = 3;\n" });
  const second = await captureStartInputs(target);
  assert.equal(second.manifest.base.revision, head);
  assert.notEqual(second.manifest.base.digest, first.manifest.base.digest);
});

test("captures staged file and directory replacements in both directions", async (context) => {
  const project = createProject(context);
  const git = fixtureGit(project);
  git("init", "--quiet");
  writeFixture(project, {
    config: "previous configuration",
    "assets/group/old.txt": "previous asset",
  });
  git("add", ".");
  commitFixture(git);

  git("rm", "-qr", "config", "assets");
  writeFixture(project, {
    "config/settings.json": "{}",
    assets: "replacement asset",
  });
  git("add", "config", "assets");

  const result = await captureGitBase({ project, specRoot: join(project, "openspec"), change });
  assert.ok(result?.kind === "git");
  assert.deepEqual(
    result.trackedChanges.map(({ path, change }) => [path, change]),
    [
      ["assets", "present"],
      ["assets/group/old.txt", "deleted"],
      ["config", "deleted"],
      ["config/settings.json", "present"],
    ],
  );
});

test("distinguishes a regular file from Git's emulated symlink", async (context) => {
  const project = createProject(context);
  const git = fixtureGit(project);
  git("init", "--quiet");
  git("config", "--local", "core.symlinks", "false");
  writeFixture(project, { link: "target.txt" });
  const object = git("hash-object", "-w", "link").trim();
  // Stage a symlink blob without requiring the host to permit creating real symlinks.
  git("update-index", "--add", "--cacheinfo", `120000,${object},link`);
  commitFixture(git);

  const request = { project, specRoot: join(project, "openspec"), change };
  const emulated = await captureGitBase(request);
  assert.ok(emulated?.kind === "git");
  assert.deepEqual(emulated.trackedChanges, []);

  git("config", "--local", "core.symlinks", "true");
  const actual = await captureGitBase(request);
  assert.ok(actual?.kind === "git");
  assert.deepEqual(
    actual.trackedChanges.map((input) => input.change === "present" && [input.path, input.mode]),
    [["link", "100644"]],
  );
  assert.notEqual(actual.digest, emulated.digest);
});
