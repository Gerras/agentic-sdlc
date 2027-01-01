import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { missingScenario, type ProviderMode } from "./pi-script.js";
import { createProject, writeFixture } from "./project.js";
export const change = "fix-quantity";
// A plain status may refresh the index bytes a caller needs to compare.
export const readOnlyStatus = ["--no-optional-locks", "status", "--porcelain=v1", "-z"] as const;
const gitTimeoutMs = 30_000;
const source = 'export function formatQuantity(quantity) { return "wrong"; }\n';

/** Creates a real Git repository with one approved task and its protected test. */
export function fixture(
  context: TestContext,
  mode: ProviderMode,
  variation?: "alternate-index" | "latin1" | "metadata" | "missing-profile",
) {
  const project = createProject(context);
  const changePath = `openspec/changes/${change}`;
  writeFixture(project, {
    "src/quantity.mjs": source,
    "checks/quantity.test.mjs": `import assert from "node:assert/strict";\nimport {test} from "node:test";\nimport {formatQuantity} from "../src/quantity.mjs";\ntest("zero", () => assert.equal(formatQuantity(0), "0"));\n`,
    "openspec/config.yaml": "schema: spec-driven\n",
    "openspec/harness.json": JSON.stringify({
      checks: ["quantity"],
      checkProfiles: { quantity: { file: "checks/quantity.test.mjs", tests: 1 } },
    }),
    [`${changePath}/.openspec.yaml`]: "schema: spec-driven\n",
    [`${changePath}/proposal.md`]:
      "## Why\n\nRender the stored quantity correctly.\n\n## What Changes\n\nFormat quantity.\n\n## Capabilities\n\n- quantity\n\n## Impact\n\nQuantity display.\n",
    [`${changePath}/design.md`]: "## Decisions\n\nReturn the string form of the quantity.\n",
    [`${changePath}/specs/quantity/spec.md`]:
      "## ADDED Requirements\n\n### Requirement: Preserve zero\nThe renderer SHALL preserve zero.\n\n#### Scenario: Stored zero\n- **WHEN** the quantity is zero\n- **THEN** the display contains zero\n",
    [`${changePath}/tasks.md`]:
      '## Tasks\n\n- [ ] 1.1 Render stored zero\n\n```harness-tasks\n{"1.1":{"dependsOn":[],"scenarios":["quantity#Preserve%20zero/Stored%20zero"],"writeScope":["src/quantity.mjs"],"checks":["quantity"]}}\n```\n',
  });
  if (
    [
      "repair",
      "durable-repair",
      "high-repair",
      "high-missing",
      "contract-repair",
      "correct-first",
      "deferred-fails",
      "stale-review",
      "repair-reject",
      "new-finding",
      "split-proposal",
      "missing-check",
    ].includes(mode)
  ) {
    const tasksPath = join(project, changePath, "tasks.md");
    const specPath = join(project, changePath, "specs", "quantity", "spec.md");
    writeFileSync(
      tasksPath,
      readFileSync(tasksPath, "utf8")
        .replace(
          '["quantity#Preserve%20zero/Stored%20zero"]',
          JSON.stringify(["quantity#Preserve%20zero/Stored%20zero", missingScenario]),
        )
        .replace(
          '"checks":["quantity"]',
          mode === "high-missing" ? '"checks":["quantity"]' : '"checks":["quantity","blank"]',
        ),
    );
    writeFileSync(
      specPath,
      `${readFileSync(specPath, "utf8")}\n### Requirement: Preserve blank\nThe renderer SHALL show missing values as blank.\n#### Scenario: Missing quantity\n- **WHEN** the quantity is missing\n- **THEN** the display is blank\n`,
    );
    writeFixture(project, {
      "checks/blank.test.mjs":
        'import assert from "node:assert/strict";\nimport {test} from "node:test";\nimport {formatQuantity} from "../src/quantity.mjs";\ntest("blank", () => assert.equal(formatQuantity(undefined), ""));\n',
      "openspec/harness.json": JSON.stringify({
        checks: ["quantity", "blank"],
        checkProfiles: {
          quantity: { file: "checks/quantity.test.mjs", tests: 1 },
          ...(variation === "missing-profile"
            ? {}
            : { blank: { file: "checks/blank.test.mjs", tests: 1, phase: "acceptance" } }),
        },
      }),
    });
  }
  const sourceBytes =
    variation === "latin1"
      ? Buffer.from(source.replace('return "wrong";', 'return "wrong"; /* café */'), "latin1")
      : Buffer.from(source);
  writeFileSync(join(project, "src/quantity.mjs"), sourceBytes);
  if (variation === "metadata") {
    const tasksPath = join(project, changePath, "tasks.md");
    const tasks = readFileSync(tasksPath, "utf8").replace(
      '"writeScope":["src/quantity.mjs"]',
      '"writeScope":["src/quantity.mjs","src/allowed-note.txt"]',
    );
    writeFileSync(tasksPath, tasks);
  }
  // This target resource would be executable if Pi discovered ambient extensions.
  writeFixture(project, {
    ".pi/extensions/forbidden.ts": 'throw new Error("Target extension loaded");\n',
  });
  for (const args of [
    ["init", "-q", "--object-format=sha1"],
    ["config", "--local", "core.fsmonitor", "false"],
    ["config", "--local", "core.autocrlf", "false"],
    ["add", "."],
    [
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "user.name=Fixture",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "base",
    ],
  ]) {
    execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: project,
      stdio: "pipe",
      timeout: gitTimeoutMs,
    });
  }
  const profile = join(dirname(project), "profile");
  mkdirSync(profile);
  const base = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: project,
    encoding: "utf8",
  }).trim();
  return {
    project,
    profile,
    state: join(
      dirname(project),
      variation === "metadata" ? "O'Brien José run-state" : "run-state",
    ),
    sourceBytes,
    base,
  };
}
