import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { type TestContext, test } from "node:test";

const biomeConfig = new URL("../../biome.json", import.meta.url);
const biomeCli = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");

const uncheckedInput = `
export function readName(value: any): string {
  return value.name;
}
`;

const persistence = `
function persist(): Promise<void> {
  return Promise.resolve();
}
`;

const floatingPromise = `${persistence}
export function recordResult(): void {
  persist();
}
`;

const permissionCheck = `
function mayDispatch(): Promise<boolean> {
  return Promise.resolve(true);
}
`;

const misusedPromise = `${permissionCheck}
export function decide(): string {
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

const consoleOutput = `
export function report(): void {
  console.log("ready");
}
`;

const testImports = `
import assert from "node:assert/strict";
import { test } from "node:test";
`;

const focusedTest = `${testImports}
test.only("computes a sum", () => {
  assert.equal(2 + 2, 4);
});
`;

const skippedTest = `${testImports}
test.skip("computes a sum", () => {
  assert.equal(2 + 2, 4);
});
`;

type Fixture = {
  path: string;
  source: string;
};

const blockingFixtures: readonly (Fixture & { category: string })[] = [
  {
    path: "src/cli/input.ts",
    source: uncheckedInput,
    category: "lint/suspicious/noExplicitAny",
  },
  {
    path: "tests/fixtures/input.ts",
    source: uncheckedInput,
    category: "lint/suspicious/noExplicitAny",
  },
  {
    path: "src/controller/state/floating.ts",
    source: floatingPromise,
    category: "lint/nursery/noFloatingPromises",
  },
  {
    path: "src/adapters/provider/floating.ts",
    source: floatingPromise,
    category: "lint/nursery/noFloatingPromises",
  },
  {
    path: "src/controller/permissions/misused.ts",
    source: misusedPromise,
    category: "lint/nursery/noMisusedPromises",
  },
  {
    path: "src/adapters/provider/misused.ts",
    source: misusedPromise,
    category: "lint/nursery/noMisusedPromises",
  },
  // The narrower routing and worker protocol overrides must retain both async checks.
  {
    path: "src/controller/routing/stages/floating.ts",
    source: floatingPromise,
    category: "lint/nursery/noFloatingPromises",
  },
  {
    path: "src/controller/routing/stages/misused.ts",
    source: misusedPromise,
    category: "lint/nursery/noMisusedPromises",
  },
  {
    path: "src/adapters/worker-protocol/messages/floating.ts",
    source: floatingPromise,
    category: "lint/nursery/noFloatingPromises",
  },
  {
    path: "src/adapters/worker-protocol/messages/misused.ts",
    source: misusedPromise,
    category: "lint/nursery/noMisusedPromises",
  },
  {
    path: "src/controller/routing/stages/missing-outcome.ts",
    source: missingOutcome,
    category: "lint/nursery/useExhaustiveSwitchCases",
  },
  {
    path: "src/adapters/worker-protocol/messages/console.ts",
    source: consoleOutput,
    category: "lint/suspicious/noConsole",
  },
  {
    path: "tests/fixtures/focused.test.ts",
    source: focusedTest,
    category: "lint/suspicious/noFocusedTests",
  },
  {
    path: "tests/fixtures/skipped.test.ts",
    source: skippedTest,
    category: "lint/suspicious/noSkippedTests",
  },
];

const passingFixtures: readonly Fixture[] = [
  {
    path: "src/adapters/provider/input.ts",
    source: `
export function readName(value: unknown): string {
  if (
    typeof value === "object" && value !== null &&
    "name" in value && typeof value.name === "string"
  ) {
    return value.name;
  }
  return "";
}
`,
  },
  {
    path: "src/controller/state/awaited.ts",
    source: `${persistence}${permissionCheck}
export async function decide(): Promise<string> {
  await persist();
  if (await mayDispatch()) {
    return "dispatch";
  }
  return "hold";
}
`,
  },
  {
    path: "src/controller/routing/stages/complete.ts",
    source: `
export function route(outcome: "accepted" | "blocked"): string {
  switch (outcome) {
    case "accepted":
      return "dispatch";
    case "blocked":
      return "hold";
  }
}
`,
  },
  {
    path: "tests/fixtures/ordinary.test.ts",
    source: `${testImports}
test("computes a sum", () => {
  assert.equal(2 + 2, 4);
});
`,
  },
  // Identical inputs in other maintained paths guard against widening rule scopes.
  { path: "src/cli/console.ts", source: consoleOutput },
  { path: "src/controller/state/console.ts", source: consoleOutput },
  { path: "src/adapters/provider/console.ts", source: consoleOutput },
  { path: "src/cli/floating.ts", source: floatingPromise },
  { path: "src/cli/misused.ts", source: misusedPromise },
  { path: "src/controller/state/missing-outcome.ts", source: missingOutcome },
  { path: "src/cli/focused.ts", source: focusedTest },
  { path: "src/cli/skipped.ts", source: skippedTest },
  // Biome 2.6.9 accepts both forms. Keep the intentional skip in this fixture only.
  {
    path: "src/controller/state/voided.ts",
    source: `${persistence}
export function recordResult(): void {
  void persist();
}
`,
  },
  {
    path: "tests/fixtures/skip-option.test.ts",
    source: `${testImports}
test("computes a sum", { skip: true }, () => {
  assert.equal(2 + 2, 4);
});
`,
  },
];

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

function runLint(context: TestContext, fixtures: readonly Fixture[], expectedStatus: number) {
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
  assert.equal(result.status, expectedStatus, result.stdout + result.stderr);
  const report: unknown = JSON.parse(result.stdout);
  assert.ok(typeof report === "object" && report !== null);
  assert.ok("diagnostics" in report && Array.isArray(report.diagnostics));
  assert.ok("summary" in report && typeof report.summary === "object" && report.summary !== null);
  assert.ok("unchanged" in report.summary);
  assert.equal(report.summary.unchanged, fixtures.length, "Biome must process every fixture");
  return report.diagnostics.map((diagnostic: unknown) => readDiagnostic(diagnostic, root));
}

test("the blocking Biome profile emits an error for each rule in its scope", (context) => {
  const actual = runLint(context, blockingFixtures, 1);
  const expected = blockingFixtures.map(({ path, category }) => ({
    path,
    category,
    severity: "error",
  }));

  const byPath = (left: { path: string }, right: { path: string }) =>
    left.path.localeCompare(right.path);
  assert.deepEqual(actual.sort(byPath), expected.sort(byPath));
});

test("the Biome profile accepts valid controls and the two documented lint blind spots", (context) => {
  assert.deepEqual(runLint(context, passingFixtures, 0), []);
});
