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
const subscriptionUsage =
  "agentic-sdlc --qualify-subscription --state-dir <dir> [--resume <run UUID>] [--close-on-input]";
const historyUsage =
  "agentic-sdlc --history --state-dir <dir> --change <change> [--project <repo>] [--spec-root openspec]";
const workedResume =
  "node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state";
const workedApproval = `${workedResume} --decision "<pending-token>"`;

test("CLI help explains how to approve one pending repair with private illustrative values", () => {
  const output = execFileSync(process.execPath, [cli, "--help"], {
    encoding: "utf8",
    timeout: helpTimeoutMs,
  });
  const lines = output.split(/\r?\n/u);
  const baseline = [
    startUsage,
    resumeUsage,
    subscriptionUsage,
    historyUsage,
    "Resume example:",
    workedResume,
  ];
  for (const line of baseline) {
    assert.ok(lines.includes(line), `Missing existing help line: ${line}`);
  }
  assert.ok(lines.includes(workedApproval), "Missing worked repair approval example");

  const guidance = lines.filter((line) => !baseline.includes(line) && line !== workedApproval).join(" ");
  assert.match(guidance, /pending\.kind/iu);
  assert.match(guidance, /approve-repair/iu);
  assert.match(guidance, /\bwait\w*\b/iu);
  assert.match(guidance, /\b(?:inspect|review|examine|check)\b/iu);
  assert.match(guidance, /\bfinding\b/iu);
  assert.match(guidance, /\bpatch\b/iu);
  assert.match(guidance, /pending\.token/iu);
  assert.match(guidance, /report\.json/iu);
  assert.match(guidance, /\b(?:same|original|that|this|matching|selected) run\b/iu);
  assert.match(guidance, /\b(?:replace|substitute|use your own|fill in)\b/iu);
  assert.match(guidance, /\b(?:UUID|ID|identifier)\b/iu);
  assert.match(guidance, /\b(?:directory|folder|state[- ]dir)\b/iu);
  // Periods within pending.token and report.json do not terminate a guidance clause.
  const clauses = guidance.split(/(?<=[.!?])\s+/u);
  assert.ok(
    clauses.some(
      (clause) =>
        /\b(?:token|it)\b/iu.test(clause) &&
        /\b(?:keep|treat|protect|remain|stay|never share|do not share|don['’]t share|never disclose|do not disclose)\b/iu.test(clause) &&
        /\b(?:private|secret|confidential|share|disclose)\b/iu.test(clause),
    ),
    "Missing private token guidance",
  );
  assert.match(guidance, /--subscription-delivery/u);
  assert.match(guidance, /\b(?:only|if and only if)\b/iu);
  assert.match(guidance, /\b(?:original(?:ly)?|start(?:ed|ing)?)\b/iu);
  assert.match(guidance, /\b(?:one|single|1) (?:repair )?(?:attempt|try)|\b(?:one|single|1) repair\b/iu);
  assert.match(guidance, /\b(?:integrat\w*|merg\w*)\b/iu);
  assert.match(guidance, /\b(?:developer|operator|human|you)\b/iu);
});
