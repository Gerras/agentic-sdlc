import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { type TestContext, test } from "node:test";

const biomeConfig = new URL("../../biome.json", import.meta.url);
const biomeCli = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");

const asyncDecisions = `
function persist(): Promise<void> {
  return Promise.resolve();
}

function mayDispatch(): Promise<boolean> {
  return Promise.resolve(true);
}

export function decide(): string {
  persist();
  if (mayDispatch()) {
    return "dispatch";
  }
  return "hold";
}
`;

const missingOutcome = `
export function route(outcome: "accepted" | "blocked"): string {
  switch (outcome) {
    case "accepted":
      return "dispatch";
    default:
      return "hold";
  }
}
`;

const consoleOutput = 'console.log("ready");';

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

function checkProfile(context: TestContext, fixtures: readonly Fixture[]) {
  const root = mkdtempSync(join(tmpdir(), "agentic-sdlc-biome-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "biome.json");
  copyFileSync(biomeConfig, config);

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

test("routing and worker overrides retain the controller and adapter promise checks", (context) => {
  const promiseErrors = ["lint/nursery/noFloatingPromises", "lint/nursery/noMisusedPromises"];
  checkProfile(context, [
    {
      path: "src/controller/routing/stages/decision.ts",
      source: asyncDecisions,
      errors: promiseErrors,
    },
    {
      path: "src/adapters/worker-protocol/messages/decision.ts",
      source: asyncDecisions,
      errors: promiseErrors,
    },
    {
      path: "src/controller/routing/stages/outcome.ts",
      source: missingOutcome,
      errors: ["lint/nursery/useExhaustiveSwitchCases"],
    },
  ]);
});

test("worker stdout is reserved for protocol messages and the CLI can print", (context) => {
  checkProfile(context, [
    {
      path: "src/adapters/worker-protocol/messages/output.ts",
      source: consoleOutput,
      errors: ["lint/suspicious/noConsole"],
    },
    { path: "src/cli/output.ts", source: consoleOutput, errors: [] },
  ]);
});
