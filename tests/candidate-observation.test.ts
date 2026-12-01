import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, unlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { type TestContext, test } from "node:test";
import { observeCandidate } from "../src/controller/policy/candidate-observation.js";
import { captureStartInputs } from "../src/controller/runs/manifest.js";
import type { RunRecord } from "../src/store/run-record.js";
import { change, createProject, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";

async function record(project: string): Promise<RunRecord> {
  const specRoot = join(project, "openspec");
  const { intake, manifest } = await captureStartInputs({ project, specRoot, change });
  return {
    project,
    specRoot,
    change,
    runId: "12345678-1234-4567-8123-123456789abc",
    startSequence: 1,
    intakeJson: JSON.stringify(intake),
    manifestJson: JSON.stringify(manifest),
    intent: {
      status: "pending",
      invocationId: "intake-fixture",
      stage: "intake",
      resultJson: null,
    },
    lease: null,
    policyEvents: [],
  };
}

function fixture(context: TestContext) {
  const project = createProject(context);
  seedExisting(join(project, "openspec"), tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Harness test",
        "-c",
        "user.email=harness@example.invalid",
        "-c",
        "core.fsmonitor=false",
        ...args,
      ],
      { cwd: project, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trimEnd();
  const init = () => {
    git("init", "--quiet", "--object-format=sha1");
    git("config", "--local", "core.autocrlf", "false");
  };
  const commit = () => {
    git("commit", "--quiet", "--no-gpg-sign", "-m", "Candidate fixture");
    return git("rev-parse", "HEAD");
  };
  return { project, git, init, commit };
}

test("observes both rename paths, removals and gitlink changes against the sealed base", async (context) => {
  const { project, git, init, commit } = fixture(context);
  init();
  writeFixture(project, { "src/export.ts": "export {};\n", "old notes.txt": "remove me\n" });
  git("add", ".");
  mkdirSync(join(project, "a-module"));
  git("update-index", "--add", "--cacheinfo", `160000,${"a".repeat(40)},a-module`);
  const base = commit();
  const run = await record(project);

  git("mv", "src/export.ts", "src/éxport.ts");
  git("rm", "--quiet", "old notes.txt");
  writeFixture(project, { "-- option-like.txt": "new\n" });
  git("add", "--", "-- option-like.txt");
  git("update-index", "--cacheinfo", `160000,${"b".repeat(40)},a-module`);
  const candidate = commit();
  writeFixture(project, { "src/live-not-in-candidate.ts": "this file is untracked\n" });
  git("replace", candidate, base);
  const gitName = process.platform === "win32" ? "git.exe" : "git";
  // A harmless host binary stands in for a target-local Git lookalike.
  copyFileSync(process.execPath, join(project, gitName));
  const previous = { GIT_DIR: process.env.GIT_DIR, PATH: process.env.PATH };
  process.env.GIT_DIR = join(project, "must-not-be-used");
  process.env.PATH = `${project}${delimiter}${previous.PATH ?? ""}`;
  try {
    assert.deepEqual(await observeCandidate(run, candidate.toUpperCase()), {
      revision: candidate,
      scope: ["-- option-like.txt", "a-module", "old notes.txt", "src/export.ts", "src/éxport.ts"],
    });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});

test("observes against the pinned dirty overlay even when a candidate shares HEAD bytes", async (context) => {
  const { project, git, init, commit } = fixture(context);
  init();
  writeFixture(project, {
    "src/dirty.ts": "initial\n",
    "src/deleted.ts": "initial\n",
    "src/recreated.ts": "initial\n",
  });
  git("add", ".");
  const originalHead = commit();
  writeFixture(project, { "src/dirty.ts": "pinned\n", "src/staged.ts": "pinned\n" });
  git("add", "src/staged.ts");
  unlinkSync(join(project, "src/deleted.ts"));
  unlinkSync(join(project, "src/recreated.ts"));
  const run = await record(project);

  writeFixture(project, { "src/recreated.ts": "initial\n", "src/fresh.ts": "new\n" });
  git("add", "-A");
  const candidate = commit();
  assert.deepEqual(await observeCandidate(run, candidate), {
    revision: candidate,
    scope: ["src/fresh.ts", "src/recreated.ts"],
  });
  assert.deepEqual(await observeCandidate(run, originalHead), {
    revision: originalHead,
    scope: ["src/deleted.ts", "src/dirty.ts", "src/recreated.ts", "src/staged.ts"],
  });
});

test("rejects candidates without a sealed Git base or a full local commit ID", async (context) => {
  const { project, git, init, commit } = fixture(context);
  const noGit = await record(project);
  await assert.rejects(observeCandidate(noGit, "0".repeat(40)), /sealed Git base/);
  init();
  git("add", ".");
  const candidate = commit();
  const run = await record(project);

  for (const other of ["HEAD", candidate.slice(0, 10), `${candidate}^1`, "./src"]) {
    await assert.rejects(observeCandidate(run, other), /full Git commit object ID/);
  }
  await assert.rejects(observeCandidate(run, "0".repeat(40)), /missing or invalid/);
  await assert.rejects(
    observeCandidate(run, git("rev-parse", "HEAD^{tree}")),
    /missing or invalid/,
  );
  await assert.rejects(
    observeCandidate({ ...run, intakeJson: "{}" }, candidate),
    /do not match the sealed manifest/,
  );
});

test("ignores the change's report files and checkbox edits while observing authored tasks and modes", async (context) => {
  const { project, git, init, commit } = fixture(context);
  init();
  git("add", ".");
  commit();

  const tasks = `openspec/changes/${change}/tasks.md`;
  const index = `openspec/changes/${change}/verification.md`;
  const lookalike = `openspec/changes/${change}/runs/notes/verification.md`;
  const foreignReport = "openspec/changes/other-change/verification.md";
  const authored = tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false).replace(
    "Format numeric values",
    "Format zero losslessly",
  );
  writeFixture(project, { [tasks]: authored });
  const run = await record(project);
  const report = `openspec/changes/${change}/runs/${run.runId}/verification.md`;

  const progressed = authored.replace("- [ ] 1.1", "- [x] 1.1");
  writeFixture(project, {
    [tasks]: progressed,
    [index]: "Index\n",
    [report]: "Report\n",
    [lookalike]: "Authored note\n",
    [foreignReport]: "Other change's index\n",
  });
  git("add", ".");
  const previous = commit();
  assert.deepEqual((await observeCandidate(run, previous)).scope, [lookalike, foreignReport]);

  writeFixture(project, {
    [tasks]: progressed.replace("Format zero losslessly", "Format numeric values"),
  });
  git("add", "--", tasks);
  assert.deepEqual((await observeCandidate(run, commit())).scope, [
    lookalike,
    tasks,
    foreignReport,
  ]);

  writeFixture(project, { [tasks]: progressed });
  git("add", "--", tasks);
  git("update-index", "--chmod=+x", "--", tasks, index);
  const blob = git("hash-object", "--", report);
  git("update-index", "--cacheinfo", `120000,${blob},${report}`);
  assert.deepEqual((await observeCandidate(run, commit())).scope, [
    report,
    lookalike,
    tasks,
    index,
    foreignReport,
  ]);
});
