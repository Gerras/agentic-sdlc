import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";

import { createProject, writeFixture } from "./intake-cli.js";
import { controlledProvider } from "./pi-provider.js";
import { alternateIndex, metadataProbe } from "./pi-regressions.js";

const exec = promisify(execFile);
const change = "fix-quantity";
const gitTimeoutMs = 30_000;
const source = 'export function formatQuantity(quantity) { return "wrong"; }\n';

/** Creates a real Git repository with one approved task and its protected test. */
function fixture(context: TestContext, variation?: "alternate-index" | "latin1" | "metadata") {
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

/** Runs the built production package command against an actual OpenAI-compatible endpoint. */
export async function launch(
  context: TestContext,
  mode: Parameters<typeof controlledProvider>[0],
  disabled: boolean,
  unavailable: "sdk" | "model" | false = false,
  variation?: "alternate-index" | "latin1" | "metadata",
) {
  const target = fixture(context, variation);
  const index = variation === "alternate-index" ? alternateIndex(target.project) : undefined;
  const probe = variation === "metadata" ? metadataProbe(target.project) : undefined;
  const provider = await controlledProvider(mode, probe?.root);
  context.after(provider.close);
  writeFileSync(
    join(target.profile, "models.json"),
    JSON.stringify({
      providers: {
        qualification: {
          baseUrl: provider.url,
          api: "openai-completions",
          apiKey: "synthetic-key",
          models: [{ id: "controlled", name: "Controlled", contextWindow: 8192, maxTokens: 1024 }],
        },
      },
    }),
  );
  const env = {
    ...process.env,
    AGENTIC_SDLC_PI_PROFILE: target.profile,
    AGENTIC_SDLC_PI_MODEL:
      unavailable === "model" ? "qualification/missing" : "qualification/controlled",
    ...(index ? { GIT_INDEX_FILE: index.indexPath } : {}),
    ...probe?.env,
    NODE_OPTIONS: [
      ...(disabled ? [`--import=${new URL("./pi-disable.js", import.meta.url).href}`] : []),
      ...(probe ? [`--import=${probe.preload}`] : []),
    ].join(" "),
    ...(unavailable === "sdk" ? { PI_QUALIFICATION_UNAVAILABLE: "1" } : {}),
  };
  const result = await exec(
    process.execPath,
    [
      "--run",
      "start",
      "--",
      "--project",
      target.project,
      "--change",
      change,
      "--state-dir",
      target.state,
      "--revision",
      target.base,
    ],
    {
      cwd: process.cwd(),
      env,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  ).catch((error: unknown) => {
    assert.ok(
      error &&
        typeof error === "object" &&
        "stdout" in error &&
        "stderr" in error &&
        "code" in error,
    );
    return { stdout: String(error.stdout), stderr: String(error.stderr), code: error.code };
  });
  assert.deepEqual(provider.errors, []);
  assert.deepEqual(readFileSync(join(target.project, "src/quantity.mjs")), target.sourceBytes);
  return { target, provider, result, index, probe };
}
