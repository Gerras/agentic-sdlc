import assert from "node:assert/strict";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { applyPatch, checkout, digest, git, patchBytes, seal } from "../v2/candidate.js";
import { createProject, writeFixture } from "./fixtures/project.js";

test("Pi checkout isolates a pinned base from staged renames, dirty bytes and untracked files", (context) => {
  const project = createProject(context);
  const candidate = join(dirname(project), "candidate");
  git(project, "init", "--quiet");
  writeFixture(project, {
    ".gitattributes": "*.txt text eol=lf\n*.bin -text\n",
    "source.txt": "committed\n",
    "before.txt": "rename me\n",
  });
  const binary = Buffer.alloc(2 * 1024 * 1024);
  binary.set([0, 13, 10, 255]);
  writeFileSync(join(project, "bytes.bin"), binary);
  git(project, "add", ".");
  git(
    project,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "base",
  );
  const revision = git(project, "rev-parse", "HEAD").trim();
  renameSync(join(project, "before.txt"), join(project, "after.txt"));
  writeFixture(project, { "source.txt": "indexed\n" });
  git(project, "add", "-A");
  writeFixture(project, { "source.txt": "local\r\n", "private.txt": "untracked" });
  const work = digest(project);
  const index = git(project, "write-tree");
  assert.equal(checkout(project, candidate, revision), revision);
  assert.equal(readFileSync(join(candidate, "source.txt"), "utf8"), "committed\n");
  assert.deepEqual(readFileSync(join(candidate, "bytes.bin")), binary);
  assert.equal(git(candidate, "ls-files"), ".gitattributes\nbefore.txt\nbytes.bin\nsource.txt\n");
  assert.equal(git(candidate, "status", "--porcelain"), "");
  writeFixture(candidate, { "source.txt": "different\r\n" });
  assert.throws(() => seal(candidate, revision), /exact file bytes/u);
  writeFixture(candidate, { "source.txt": "verified\n" });
  const sealed = seal(candidate, revision);
  const replay = join(dirname(project), "replay");
  checkout(project, replay, revision);
  applyPatch(replay, patchBytes(sealed));
  assert.equal(digest(replay), sealed.digest);
  assert.equal(git(replay, "write-tree").trim(), sealed.tree);
  assert.equal(git(project, "write-tree"), index);
  assert.equal(digest(project), work);
});
