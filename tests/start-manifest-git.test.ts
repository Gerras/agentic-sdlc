import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { captureGitBase } from "../src/controller/runs/manifest-base.js";
import { change, createProject, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";

const mappings = { "1.1": taskOne, "1.2": taskTwo };

test("pins the Git revision and scoped tracked work without copying local source or credentials", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  seedExisting(specRoot, tasksDocument(mappings, false));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: project,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  git("init", "--quiet");
  writeFixture(project, {
    "tracked.ts": "export const version = 1;\n",
    "deleted.ts": "export const old = true;\n",
    ".env": "TOKEN=committed-fixture-placeholder\n",
  });
  git("add", ".");
  git("add", "-f", ".env");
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
  const first = await captureGitBase(target);
  assert.equal(git("status", "--porcelain"), before);
  assert.ok(first && first.kind === "git");
  assert.equal(first.revision, head);
  assert.deepEqual(
    first.trackedChanges.map(({ path, change }) => [path, change]),
    [
      ["deleted.ts", "deleted"],
      ["staged.ts", "present"],
      ["tracked.ts", "present"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(first), /TOKEN=|export const version|unrelated\.ts/);
  writeFixture(project, { "tracked.ts": "export const version = 3;\n" });
  const second = await captureGitBase(target);
  assert.ok(second && second.kind === "git");
  assert.equal(second.revision, head);
  assert.notEqual(second.digest, first.digest);
});
