import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { change } from "./fixtures/pi-project.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitFixture } from "./fixtures/pi-risk.js";

test("the terminal shows B's evidence, dismisses without a decision and submits a scoped replan", async (t) => {
  const run = await recoveryProject(t, "new-finding", undefined, {
    preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
    env: { PI_TEST_STDIN_TTY: "1", PI_TEST_STDOUT_TTY: "1" },
  });
  const file = "src/quantity.mjs";
  const source = readFileSync(join(run.target.project, file), "utf8");
  commitFixture(run.target, file, `${source}// /private/host/path\n`);
  const start = run.launch([
    "--project",
    run.target.project,
    "--change",
    change,
    "--await-exhaustion-decision",
    "--max-traversals",
    "2",
  ]);
  const { runId } = await event(start.admitted);
  const waiting = await start.done;
  assert.match(waiting.stdout, /--review-exhaustion/u);
  const path = join(run.target.state, runId, "report.json");
  const bytes = readFileSync(path, "utf8");
  const { pending, attempts } = reportOf(bytes);
  assert.ok(pending?.kind === "review-exhausted");
  const args = ["--resume", runId, "--review-exhaustion"];
  const prompt = run.launch(args);
  await event(prompt.picker);
  prompt.input("\x1b");
  const dismissed = await prompt.done;
  assert.equal(dismissed.code, 0, dismissed.stderr);
  const screen = dismissed.stdout;
  for (const attempt of attempts) {
    assert.ok(screen.includes(attempt.candidate.digest));
  }
  assert.ok(screen.includes(pending.invocationId));
  assert.match(screen, /Write scope: src\/quantity.mjs/u);
  assert.match(screen, /Check quantity on B: passed \(1\/1 passed\)/u);
  assert.match(screen, /Review A: changes_requested/u);
  assert.match(screen, /Review B finding: Stored zero/u);
  assert.match(screen, /Scenario ID: quantity#Preserve%20zero\/Stored%20zero/u);
  assert.match(screen, /Traversals left: 1/u);
  assert.match(screen, /Candidate B diff:/u);
  assert.match(screen, /return quantity === undefined/u);
  assert.match(screen, /\[private label\] \[see private report\]/u);
  assert.ok(!screen.includes(pending.token));
  assert.ok(!screen.includes(run.target.project));
  assert.doesNotMatch(screen, /private\/host|Recheck how the renderer|TAP version/u);
  assert.equal(readFileSync(path, "utf8"), bytes);
  assert.equal(run.provider.arrivals.length, 10);

  const choose = run.launch(args);
  await event(choose.picker);
  const feedback = "Verify the stored zero case.";
  choose.input(`\x1b[B\r${feedback}\r`);
  const result = await choose.done;
  assert.equal(result.code, 1);
  const final = reportOf(readFileSync(path, "utf8"));
  assert.deepEqual(final.decisions, [{ ...pending, action: "replan", feedback }]);
  assert.deepEqual(final.attempts, attempts);
  assert.ok(final.replan?.proposal?.receipt.prompt.includes(feedback));
  assert.equal(final.acceptance, undefined);
  assert.equal(run.provider.arrivals.length, 12);
  assert.ok(!result.stdout.includes(pending.token));
  assert.ok(!result.stderr.includes(pending.token));
});
