import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { change, createProject, parseReport, snapshot, startCommand } from "./intake-cli.js";

const exec = promisify(execFile);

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
