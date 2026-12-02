import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { change, createProject, parseReport, snapshot, startCommand } from "./intake-cli.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../../src/cli/index.js", import.meta.url));

type RunFixture = ReturnType<typeof createRunFixture>;

export function createRunFixture(context: TestContext) {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  return {
    project,
    specRoot,
    changeRoot: join(specRoot, "changes", change),
    stateDir: join(dirname(project), "harness state"),
  };
}

function runStartCommand(fixture: RunFixture, key: string, extra: string[]) {
  return startCommand(fixture.project, ["--request-key", key, ...extra], change, fixture.stateDir);
}

function parseRun(stdout: string) {
  const run = parseReport(stdout);
  assert.ok("runId" in run && typeof run.runId === "string");
  assert.match(run.runId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.ok("reportPath" in run && typeof run.reportPath === "string");
  assert.ok("invocationId" in run && typeof run.invocationId === "string");
  assert.ok("dispatchStatus" in run && typeof run.dispatchStatus === "string");
  return {
    runId: run.runId,
    reportPath: run.reportPath,
    invocationId: run.invocationId,
    dispatchStatus: run.dispatchStatus,
    output: run,
  };
}

export async function startRun(fixture: RunFixture, key: string, extra: string[] = []) {
  const { stdout } = await exec(...runStartCommand(fixture, key, extra));
  return parseRun(stdout);
}

export async function startWithoutReply(fixture: RunFixture, key: string, extra: string[] = []) {
  const [command, args, { cwd, timeout }] = runStartCommand(fixture, key, extra);
  const child = spawn(command, args, { cwd, timeout, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const [code, signal]: unknown[] = await once(child, "close");
  assert.equal(signal, null, stderr);
  assert.equal(code, 0, stderr);
}

async function runCommand(fixture: RunFixture, command: "resume" | "status", runId: string) {
  const { stdout } = await exec(
    process.execPath,
    [cli, command, "--run", runId, "--state-dir", fixture.stateDir],
    { cwd: dirname(fixture.project), encoding: "utf8", timeout: 30_000 },
  );
  return parseRun(stdout);
}

export async function resumeRun(fixture: RunFixture, runId: string) {
  const run = await runCommand(fixture, "resume", runId);
  assert.ok("transition" in run.output && typeof run.output.transition === "string");
  return { ...run, transition: run.output.transition };
}

export function statusRun(fixture: RunFixture, runId: string) {
  return runCommand(fixture, "status", runId);
}

export function deliveryEntryRows(fixture: RunFixture) {
  using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"), { readOnly: true });
  return database
    .prepare(`
      SELECT run_id, cause_invocation_id, entry_id, node_id, attempt_id, invocation_json
      FROM workflow_dispatch_intents
      ORDER BY run_id
    `)
    .all();
}

export function runRows(fixture: RunFixture) {
  using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"), { readOnly: true });
  return database
    .prepare(`
    SELECT run_id, request_key, start_sequence, generation, owner_id, owner_pid, manifest_json,
           invocation_id, status, result_json
    FROM runs JOIN initial_intents USING (run_id)
    ORDER BY start_sequence
  `)
    .all();
}

export function authoredSnapshot(fixture: RunFixture) {
  const root = join("openspec", "changes", change);
  const reports = join(root, "runs");
  return snapshot(fixture.project).filter(({ path }) => {
    const generated = path === join(root, "verification.md") || path === reports;
    return !generated && dirname(path) !== reports && dirname(dirname(path)) !== reports;
  });
}
