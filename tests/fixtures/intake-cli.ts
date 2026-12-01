import assert from "node:assert/strict";

import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../src/cli/index.js", import.meta.url));
export const change = "fix-export";
export const stockSchema = "schema: spec-driven\n";

export function createProject(context: TestContext) {
  const fixture = mkdtempSync(join(tmpdir(), "agentic-sdlc-intake-"));
  // An early intake rejection can briefly leave Git holding the project cwd on Windows.
  context.after(() => rm(fixture, { recursive: true, force: true, maxRetries: 5 }));
  const project = join(fixture, "project with spaces");
  mkdirSync(project);
  return realpathSync(project);
}

export function writeFixture(root: string, files: Readonly<Record<string, string>>) {
  for (const [path, content] of Object.entries(files)) {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  }
}

export function snapshot(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return {
        path: relative(root, path),
        contents: entry.isFile() ? readFileSync(path) : null,
      };
    })
    .sort((left, right) => left.path.localeCompare(right.path));
}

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
