import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { change, snapshot } from "./project.js";

export { change, createProject, snapshot, stockSchema, writeFixture } from "./project.js";

const cli = fileURLToPath(new URL("../../src/cli/index.js", import.meta.url));

export function snapshotAfterStart(project: string, output: object) {
  assert.ok("reportPath" in output && typeof output.reportPath === "string");
  const report = relative(project, output.reportPath);
  const run = dirname(report);
  const runs = dirname(run);
  const generated = new Set([
    report,
    run,
    runs,
    join(runs, ".ledger"),
    join(runs, ".ledger.lock"),
    join(dirname(runs), "verification.md"),
  ]);
  return snapshot(project).filter((entry) => !generated.has(entry.path));
}

export function startCommand(
  project: string,
  args: string[],
  selectedChange = change,
  stateDir = join(dirname(project), "harness state"),
) {
  return [
    process.execPath,
    [
      cli,
      "start",
      "--project",
      project,
      "--change",
      selectedChange,
      "--state-dir",
      stateDir,
      ...args,
    ],
    { cwd: dirname(project), encoding: "utf8", timeout: 30_000 },
  ] as const;
}

export function start(project: string, args: string[] = [], selectedChange = change) {
  const result = spawnSync(...startCommand(project, args, selectedChange));
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

export function parseReport(stdout: string) {
  const output: unknown = JSON.parse(stdout);
  assert.ok(output && typeof output === "object");
  return output;
}

export function report(result: ReturnType<typeof start>) {
  assert.equal(result.status, 0, result.stderr);
  return parseReport(result.stdout);
}

export function readScenario(value: unknown) {
  assert.ok(value && typeof value === "object");
  assert.ok("id" in value && typeof value.id === "string");
  assert.ok("text" in value && typeof value.text === "string");
  return [value.id, value.text] as const;
}
