import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../../v2/cli.ts", import.meta.url));
const helpTimeoutMs = 10_000;
const startUsage =
  "agentic-sdlc --project <repo> --change <approved-change> [--spec-root openspec] [--revision HEAD] [--state-dir <dir>] [--request-key <key>] [--await-repair-approval] [--max-submissions <count>] [--close-on-input]";
const resumeUsage =
  "agentic-sdlc --resume <run UUID> --state-dir <dir> [--decision <token>] [--close-on-input]";
const workedCommand =
  "node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state";

test("CLI help shows a worked resume example and retains both usage lines", () => {
  const output = execFileSync(process.execPath, [cli, "--help"], {
    encoding: "utf8",
    timeout: helpTimeoutMs,
  });
  const lines = output.split(/\r?\n/u);
  assert.ok(lines.includes(startUsage), "Missing start usage");
  assert.ok(lines.includes(resumeUsage), "Missing resume usage");
  assert.ok(lines.includes(workedCommand), "Missing worked resume example");
});
