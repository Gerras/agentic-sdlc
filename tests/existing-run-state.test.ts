import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { captureStartInputs } from "../src/controller/runs/manifest.js";
import { RunStore } from "../src/store/run-store.js";
import { change, parseReport, snapshot } from "./fixtures/intake-cli.js";
import { seedExisting, tasksDocument } from "./fixtures/intake-export.js";
import { createRunFixture } from "./fixtures/run-cli.js";

type Fixture = ReturnType<typeof createRunFixture>;

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const cliTimeoutMs = 30_000;
const runCommands = [
  ["status"],
  ["observe", "--task", "1.1", "--scope", "src/export.ts"],
  ["decide", "--task", "1.1", "--kind", "informational", "--reason", "Review recorded"],
  ["resume"],
] as const;

function callRun(fixture: Fixture, stateDir: string, runId: string, command: readonly string[]) {
  const result = spawnSync(
    process.execPath,
    [cli, ...command, "--run", runId, "--state-dir", stateDir],
    { cwd: dirname(fixture.project), encoding: "utf8", timeout: cliTimeoutMs, windowsHide: true },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function seedV1(
  fixture: Fixture,
  stateDir: string,
  runId: string,
  inputs = { intake: {}, manifest: {} },
) {
  mkdirSync(stateDir, { recursive: true });
  const databasePath = join(stateDir, "runs.sqlite");
  using ledger = new DatabaseSync(databasePath);
  ledger.exec(readFileSync(join("tests", "fixtures", "run-ledger-v1.sql"), "utf8"));
  ledger.prepare("INSERT INTO run_store VALUES (1, ?)").run(randomUUID());
  ledger
    .prepare(`
      INSERT INTO runs (run_id, request_key, fingerprint, project, spec_root, change_id,
        intake_json, manifest_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      runId,
      "legacy-request",
      "legacy-fingerprint",
      fixture.project,
      fixture.specRoot,
      change,
      JSON.stringify(inputs.intake),
      JSON.stringify(inputs.manifest),
    );
  ledger
    .prepare("INSERT INTO initial_intents (run_id, invocation_id, stage) VALUES (?, ?, ?)")
    .run(runId, `${runId}:initial`, "observe-intake");
  return databasePath;
}

test("run-ID commands leave a v1 ledger inside the recorded project untouched", (t) => {
  const fixture = createRunFixture(t);
  const runId = randomUUID();
  const inside = join(fixture.project, "legacy state");
  const databasePath = seedV1(fixture, inside, runId);

  const directoryAlias = join(dirname(fixture.project), "linked state");
  symlinkSync(inside, directoryAlias, "junction");
  const paths = [inside, directoryAlias];
  if (process.platform !== "win32") {
    // File symlinks can require elevated privileges on Windows.
    mkdirSync(fixture.stateDir);
    symlinkSync(databasePath, join(fixture.stateDir, "runs.sqlite"), "file");
    paths.push(fixture.stateDir);
  }

  const before = snapshot(dirname(fixture.project));
  for (const path of paths) {
    for (const command of runCommands) {
      const result = callRun(fixture, path, runId, command);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /state directory outside the target project/);
      assert.deepEqual(snapshot(dirname(fixture.project)), before);
    }
  }
});

test("run-ID commands leave absent state, an empty directory and another run's v1 ledger untouched", (t) => {
  const fixture = createRunFixture(t);
  const runId = randomUUID();
  const missing = join(fixture.project, "missing state");
  const empty = join(fixture.project, "empty state");
  mkdirSync(empty);
  seedV1(fixture, fixture.stateDir, randomUUID());

  const before = snapshot(dirname(fixture.project));
  for (const stateDir of [missing, empty, fixture.stateDir]) {
    for (const command of runCommands) {
      const result = callRun(fixture, stateDir, runId, command);
      assert.equal(result.status, 1, result.stdout);
      assert.ok(result.stderr.includes(`Unknown run ${runId}`), result.stderr);
      assert.deepEqual(snapshot(dirname(fixture.project)), before);
    }
  }
});

test("a run-ID command upgrades a populated v1 ledger at an authorized state path", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, tasksDocument(undefined));
  const runId = randomUUID();
  const inputs = await captureStartInputs({
    project: fixture.project,
    specRoot: fixture.specRoot,
    change,
  });
  const path = seedV1(fixture, fixture.stateDir, runId, inputs);
  const result = callRun(fixture, fixture.stateDir, runId, ["resume"]);
  assert.equal(result.status, 0, result.stderr);
  assert.partialDeepStrictEqual(parseReport(result.stdout), {
    runId,
    dispatchStatus: "succeeded",
    transition: "committed",
  });
  const report = join(fixture.changeRoot, "runs", runId, "verification.md");
  assert.equal(existsSync(report), true);
  using ledger = new DatabaseSync(path, { readOnly: true });
  assert.partialDeepStrictEqual(ledger.prepare("PRAGMA user_version").get(), { user_version: 4 });
});

test("a checked open refuses to recreate a removed ledger or upgrade its replacement", async (t) => {
  const fixture = createRunFixture(t);
  const runId = randomUUID();
  const path = realpathSync(seedV1(fixture, fixture.stateDir, runId));
  const { ledgerId } = await RunStore.readRunLocation(path, runId);

  renameSync(path, join(fixture.stateDir, "previous.sqlite"));
  await assert.rejects(RunStore.open(path, ledgerId), { code: "ENOENT" });
  assert.equal(existsSync(path), false);

  seedV1(fixture, fixture.stateDir, runId);
  const before = snapshot(fixture.stateDir);
  await assert.rejects(RunStore.open(path, ledgerId), /ledger changed before opening/);
  assert.deepEqual(snapshot(fixture.stateDir), before);
});
