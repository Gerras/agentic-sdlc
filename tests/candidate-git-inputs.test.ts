import assert from "node:assert/strict";
import { existsSync, readFileSync, truncateSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bytesPerMebibyte } from "../src/controller/bytes.js";
import { isRecord } from "../src/controller/intake/openspec.js";
import { observeCandidate } from "../src/controller/policy/candidate-observation.js";
import { readGitTree } from "../src/controller/runs/manifest-base.js";
import { digestBytes, digestRecord } from "../src/controller/runs/manifest-digest.js";
import { fixture, record } from "./fixtures/git-candidate.js";
import { change, writeFixture } from "./fixtures/intake-cli.js";

const tasks = `openspec/changes/${change}/tasks.md`;

test("streams a dirty candidate blob larger than the Git metadata output limit", async (context) => {
  const { project, git, init, commit } = fixture(context);
  init();
  const payload = "assets/payload.bin";
  writeFixture(project, { [payload]: "original" });
  git("add", ".");
  const head = commit();
  const file = join(project, payload);
  truncateSync(file, 64 * bytesPerMebibyte + 1);
  const run = await record(project);

  git("add", "--", payload);
  assert.deepEqual((await observeCandidate(run, commit())).scope, []);
  assert.deepEqual((await observeCandidate(run, head)).scope, [payload]);
});

test("compares canonical CRLF inputs and the selected task mode without executing a filter", async (context) => {
  const { project, git, init, commit } = fixture(context);
  init();
  // update-index can stage an executable bit independently of the checkout on any host.
  git("config", "--local", "core.filemode", "true");
  const source = "src/unmodified.ts";
  writeFixture(project, {
    ".gitattributes": "*.md text eol=crlf\n*.ts text eol=crlf filter=marker\n",
    [source]: "export const version = 1;\n",
  });
  git("add", ".");
  const head = commit();
  for (const path of [source, tasks]) {
    unlinkSync(join(project, path));
  }
  git("checkout", "--", source, tasks);
  assert.match(readFileSync(join(project, source), "utf8"), /\r\n/u);
  const taskSource = readFileSync(join(project, tasks), "utf8");
  assert.match(taskSource, /\r\n/u);
  assert.equal(git("status", "--porcelain"), "");

  git("config", "--local", "filter.marker.clean", "echo invoked > filter-marker && cat");
  const clean = await record(project);
  assert.deepEqual((await observeCandidate(clean, head)).scope, []);
  assert.equal(existsSync(join(project, "filter-marker")), false);
  git("config", "--local", "--unset", "filter.marker.clean");

  git("update-index", "--chmod=+x", "--", tasks);
  const changedSource = "export const version = 2;\r\n";
  writeFixture(project, { [source]: changedSource });
  const staged = await record(project);
  const manifest: unknown = JSON.parse(staged.manifestJson);
  assert.ok(isRecord(manifest) && isRecord(manifest.base));
  assert.ok(Array.isArray(manifest.base.trackedChanges));
  assert.deepEqual(
    manifest.base.trackedChanges.find((input: unknown) => isRecord(input) && input.path === source),
    {
      path: source,
      change: "present",
      mode: "100644",
      digest: digestBytes(changedSource),
      gitDigest: digestBytes(changedSource.replaceAll("\r\n", "\n")),
    },
  );
  assert.deepEqual((await observeCandidate(staged, head)).scope, [tasks, source]);

  writeFixture(project, { [tasks]: taskSource.replace("- [ ] 1.1", "- [x] 1.1") });
  git("add", "--", source, tasks);
  git("update-index", "--chmod=+x", "--", tasks);
  assert.deepEqual((await observeCandidate(staged, commit())).scope, []);
});

test("auto line endings preserve binary and previously indexed CRLF bytes", async (context) => {
  const { project, git, init, commit } = fixture(context);
  init();
  const auto = "auto.txt";
  const binary = "binary.dat";
  const legacy = "legacy.txt";
  writeFixture(project, {
    [auto]: "clean LF\n",
    [binary]: "old\x00\r\n",
    [legacy]: "previously committed CRLF\r\n",
  });
  git("add", ".");
  commit();
  git("config", "--local", "core.autocrlf", "true");
  writeFixture(project, {
    [auto]: "clean LF\r\n",
    [binary]: "new\x00\r\n",
    [legacy]: "updated CRLF\r\n",
  });
  const run = await record(project);
  git("add", "--", auto, binary, legacy);
  const candidate = commit();
  for (const path of [binary, legacy]) {
    assert.equal(
      git("rev-parse", `${candidate}:${path}`),
      git("hash-object", "--no-filters", "--", path),
    );
  }
  assert.deepEqual((await observeCandidate(run, candidate)).scope, []);

  writeFixture(project, { [binary]: "new\x00\n", [legacy]: "updated CRLF\n" });
  git("add", "--", binary, legacy);
  assert.deepEqual((await observeCandidate(run, commit())).scope, [binary, legacy]);
});

test("observes an existing manifest that predates explicit selected task modes", async (context) => {
  const { project, git, init, commit } = fixture(context);
  init();
  git("add", ".");
  commit();
  const run = await record(project);
  const manifest: unknown = JSON.parse(run.manifestJson);
  assert.ok(isRecord(manifest) && isRecord(manifest.base));
  assert.ok(typeof manifest.base.tree === "string");
  const baseline = (await readGitTree(project, manifest.base.tree)).filter(
    ({ path }) => path !== tasks,
  );
  delete manifest.base.taskFile;
  manifest.base.digest = digestRecord({ baseline, trackedChanges: manifest.base.trackedChanges });
  const { digest: _oldDigest, ...payload } = manifest;
  const older = {
    ...run,
    manifestJson: JSON.stringify({ ...payload, digest: digestRecord(payload) }),
  };
  const path = join(project, tasks);
  writeFixture(project, { [tasks]: readFileSync(path, "utf8").replace("- [ ] 1.1", "- [x] 1.1") });
  git("add", "--", tasks);
  assert.deepEqual((await observeCandidate(older, commit())).scope, []);
});
