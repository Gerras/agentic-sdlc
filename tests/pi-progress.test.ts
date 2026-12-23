import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { git } from "../v2/candidate.js";
import { docker, qualifyCheck, startedContainer } from "./fixtures/pi-check-process.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

const privateMarker = "SYNTHETIC_PRIVATE_DISPLAY_CREDENTIAL";
const privatePath = "C:/private/synthetic-user/secret.txt";
const misleading = `${privateMarker} ${privatePath} \x1b[2J CHECK PASSED`;
const heldCheckMs = 7000;
const displayWaitMs = 5000;
const displayPollMs = 25;

/** Commits identical disposable approved inputs with private tool and check content. */
function prepare(target: { project: string; base: string }) {
  appendFileSync(join(target.project, "src/quantity.mjs"), `/* ${misleading} */\n`);
  git(target.project, "add", "src/quantity.mjs");
  qualifyCheck(
    target,
    `async () => { console.log(${JSON.stringify(misleading)}); await new Promise(resolve => setTimeout(resolve, ${heldCheckMs})); assert.equal(formatQuantity(0), "0"); }`,
  );
}

/** Reads the actual in-progress stderr without waiting for the supervised CLI's final result. */
async function waitForDisplay(current: () => string, pattern: RegExp) {
  const end = Date.now() + displayWaitMs;
  while (Date.now() < end) {
    const text = current();
    if (pattern.test(text)) {
      return text;
    }
    await delay(displayPollMs);
  }
  assert.match(current(), pattern);
  return current();
}

/** Rejects all known private fixture values and the injected terminal control in public output. */
function assertSafe(text: string, token?: string) {
  assert.ok(!text.includes(privateMarker));
  assert.ok(!text.includes(privatePath));
  assert.ok(!text.includes("\x1b[2J"));
  assert.ok(!text.includes("Repair this reviewed candidate"));
  assert.ok(!text.includes('"prompt"'));
  if (token) {
    assert.ok(!text.includes(token));
  }
}

test("terminal and headless native delivery verify the same repaired patch, with live check and safe operator evidence", async (context) => {
  const interactive = await recoveryProject(context, "durable-repair", undefined, {
    preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
    env: { PI_TEST_STDOUT_TTY: "1" },
    findingObservation: misleading,
  });
  prepare(interactive.target);
  const first = interactive.startRun(true);
  const admitted = await event(first.admitted);
  const container = await startedContainer(admitted.runId);
  const running = await waitForDisplay(
    first.display,
    /\[pi\] Check quantity on [a-f0-9]{12}: running/u,
  );
  assert.equal(docker("inspect", "--format", "{{.State.Running}}", container.id), "true");
  assert.equal(interactive.provider.requests.length, 4);
  assert.match(running, /Change fix-quantity \| Task 1.1/u);
  assert.match(running, /Stage: Verify candidate A/u);
  assert.match(running, /Role implementer \| qualification\/controlled \| effort off/u);
  assert.match(running, /Provisional implementer tool edit: completed src\/quantity.mjs/u);
  assert.match(running, /Provisional implementer tool write: denied or failed/u);
  assert.doesNotMatch(
    running,
    /checks\/quantity\.test\.mjs|Check quantity on A: passed|awaiting developer review/u,
  );
  assertSafe(running);
  const parked = await first.done;
  assert.equal(parked.code, 1, parked.stderr + parked.stdout);
  const compact = JSON.parse(parked.stdout);
  assert.equal(compact.runId, admitted.runId);
  assert.equal(compact.status, "waiting");
  assert.match(compact.nextAction, /Repair approval pending/u);
  assert.ok(!("attempts" in compact) && !("pending" in compact));
  const original = reportOf(readFileSync(join(interactive.target.state, compact.report), "utf8"));
  assert.ok(original.pending);
  const token = original.pending.token;
  assert.match(parked.stderr, /Review finding: Missing quantity on candidate [a-f0-9]{12}/u);
  assert.match(parked.stderr, /Repair approval pending/u);
  assert.match(parked.stderr, /Stage: Waiting for Repair/u);
  assert.doesNotMatch(parked.stderr, /Stage: Verify candidate B/u);
  assert.match(parked.stderr, /Check quantity on A: passed/u);
  assertSafe(parked.stderr + parked.stdout, token);
  assert.ok(interactive.provider.requests.some((body) => body.includes(privateMarker)));
  assert.ok(JSON.stringify(original).includes(privateMarker));

  const repaired = await interactive.resume(admitted.runId, token).done;
  assert.equal(repaired.code, 0, repaired.stderr + repaired.stdout);
  const result = JSON.parse(repaired.stdout);
  assert.equal(result.status, "accepted");
  assert.equal(result.integration, "awaiting developer review");
  assert.match(repaired.stderr, /Review finding: Missing quantity/u);
  assert.match(repaired.stderr, /Role repair \| qualification\/controlled/u);
  assert.match(repaired.stderr, /Stage: Verify candidate B/u);
  assert.match(repaired.stderr, /Check blank on B: passed/u);
  assert.match(repaired.stderr, /Review B: approved/u);
  assert.match(repaired.stderr, /accepted, awaiting developer review/u);
  assert.match(repaired.stderr, /Budget 10 spent \| 0 held \| 54\/64 left/u);
  assertSafe(repaired.stderr + repaired.stdout, token);
  assert.equal(result.report, `${admitted.runId}/report.json`);
  assert.ok(!repaired.stdout.includes(interactive.target.state.replaceAll("\\", "\\\\")));
  const accepted = reportOf(readFileSync(join(interactive.target.state, result.report), "utf8"));
  assert.equal(accepted.acceptance?.patchDigest, result.patchDigest);

  const headless = await recoveryProject(context, "durable-repair", undefined, {
    findingObservation: misleading,
  });
  prepare(headless.target);
  const headlessParked = reportOf((await headless.startRun(true).done).stdout);
  assert.ok(headlessParked.pending);
  const headlessResult = await headless.resume(headlessParked.runId, headlessParked.pending.token)
    .done;
  assert.equal(headlessResult.code, 0, headlessResult.stderr);
  const headlessAccepted = reportOf(headlessResult.stdout);
  assert.ok(!headlessResult.stderr.includes("[pi] "));
  assert.deepEqual(
    accepted.attempts.map((item) => ({
      digest: item.candidate.digest,
      patch: item.candidate.diff,
      checks: item.checks.map((check) => ({
        name: check.name,
        passed: check.passed,
        observations: check.observations,
      })),
      decision: item.review?.result?.decision,
    })),
    headlessAccepted.attempts.map((item) => ({
      digest: item.candidate.digest,
      patch: item.candidate.diff,
      checks: item.checks.map((check) => ({
        name: check.name,
        passed: check.passed,
        observations: check.observations,
      })),
      decision: item.review?.result?.decision,
    })),
  );
  assert.equal(accepted.repairs, headlessAccepted.repairs);
  assert.equal(accepted.decisions.length, headlessAccepted.decisions.length);
  assert.equal(accepted.budget.settled, headlessAccepted.budget.settled);
  assert.deepEqual(accepted.budget.observedUsage, headlessAccepted.budget.observedUsage);
  assert.equal(interactive.provider.arrivals.length, headless.provider.arrivals.length);
  assert.equal(interactive.provider.arrivals.length, 10);
});
