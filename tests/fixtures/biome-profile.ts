import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { TestContext } from "node:test";

const repo = new URL("../../../", import.meta.url);
const pluginPaths = ["scripts/contract-literals.grit", "scripts/resource-limits.grit"];
const biomeCli = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");

type Fixture = {
  path: string;
  source: string;
  errors: readonly string[];
};

function readDiagnostic(value: unknown, root: string) {
  assert.ok(typeof value === "object" && value !== null);
  assert.ok("category" in value && typeof value.category === "string");
  assert.ok("severity" in value && typeof value.severity === "string");
  assert.ok("location" in value && typeof value.location === "object" && value.location !== null);
  assert.ok("path" in value.location && typeof value.location.path === "string");

  return {
    path: relative(root, resolve(root, value.location.path)).replaceAll(sep, "/"),
    category: value.category,
    severity: value.severity,
  };
}

export function checkProfile(context: TestContext, fixtures: readonly Fixture[]) {
  const root = mkdtempSync(join(tmpdir(), "agentic-sdlc-biome-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "biome.json");
  copyFileSync(new URL("biome.json", repo), config);
  for (const path of pluginPaths) {
    const plugin = join(root, path);
    mkdirSync(dirname(plugin), { recursive: true });
    copyFileSync(new URL(path, repo), plugin);
  }

  for (const fixture of fixtures) {
    const path = join(root, fixture.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, fixture.source);
  }

  const env = { ...process.env };
  delete env.BIOME_BINARY;
  const result = spawnSync(
    process.execPath,
    [
      biomeCli,
      "lint",
      "--config-path",
      config,
      "--reporter=json",
      "--max-diagnostics=none",
      ...fixtures.map((fixture) => fixture.path),
    ],
    { cwd: root, encoding: "utf8", env },
  );

  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const report: unknown = JSON.parse(result.stdout);
  assert.ok(typeof report === "object" && report !== null);
  assert.ok("diagnostics" in report && Array.isArray(report.diagnostics));
  assert.ok("summary" in report && typeof report.summary === "object" && report.summary !== null);
  assert.ok("unchanged" in report.summary);
  assert.equal(report.summary.unchanged, fixtures.length, "Biome must process every fixture");
  const diagnostics = report.diagnostics.map((diagnostic: unknown) =>
    readDiagnostic(diagnostic, root),
  );
  for (const { path, errors } of fixtures) {
    const actual = diagnostics.filter((diagnostic) => diagnostic.path === path);
    if (errors.length === 0) {
      assert.deepEqual(actual, [], path);
    }
    for (const rule of errors) {
      assert.ok(
        actual.some(({ category, severity }) => category === rule && severity === "error"),
        `Expected ${rule} to block ${path}; got ${JSON.stringify(actual)}`,
      );
    }
  }
}
