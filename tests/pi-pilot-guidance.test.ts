import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createProject, writeFixture } from "./fixtures/intake-cli.js";
import { syntheticBaseline } from "./fixtures/pi-pilot-script.js";

const checkFile = "openspec/changes/add-repair-approval-help/repair-approval-help.test.mjs";
const checkTimeoutMs = 15_000;
const example =
  'node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state --decision "<pending-token>"';
const guidance = [
  "When a run is waiting and pending.kind is approve-repair, inspect the review finding and patch first.",
  "Replace the sample ID, directory and token using pending.token from the same run's private report.json.",
  "Keep pending.token private.",
  "Add --subscription-delivery only if that run started with it.",
  "This allows one attempt to repair. The developer decides whether to integrate the patch.",
];

test("the protected approval check accepts equivalent guidance and refuses absent safety instructions", (context) => {
  const root = createProject(context);
  const snapshot: unknown = JSON.parse(
    readFileSync(join(process.cwd(), "tests/fixtures/pi-pilot-approval.json"), "utf8"),
  );
  assert.ok(snapshot && typeof snapshot === "object" && checkFile in snapshot);
  const check = snapshot[checkFile];
  assert.ok(typeof check === "string");
  writeFixture(root, { [checkFile]: check });

  /** Runs the actual protected Node test over a disposable synthetic help entry point. */
  function observe(lines: readonly string[], expected: number) {
    writeFixture(root, {
      "v2/cli.ts": lines.map((line) => `console.log(${JSON.stringify(line)});`).join("\n"),
    });
    // A nested native test invocation must not inherit Node's parent test-file context.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", join(root, checkFile)],
      {
        cwd: root,
        env,
        encoding: "utf8",
        timeout: checkTimeoutMs,
      },
    );
    assert.equal(result.status, expected, result.stdout + result.stderr);
    assert.match(result.stdout, /^# tests 1$/mu);
    assert.match(result.stdout, new RegExp(`^# pass ${1 - expected}$`, "mu"));
    assert.match(result.stdout, new RegExp(`^# fail ${expected}$`, "mu"));
  }

  observe([...syntheticBaseline, ...guidance, example], 0);
  observe([...syntheticBaseline, example, ...[...guidance].reverse()], 0);
  observe([...syntheticBaseline.slice(1), example, ...guidance], 1);
  observe([...syntheticBaseline, ...guidance], 1);
  for (const omitted of guidance) {
    observe([...syntheticBaseline, example, ...guidance.filter((line) => line !== omitted)], 1);
  }
});
