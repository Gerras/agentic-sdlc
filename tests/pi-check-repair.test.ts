import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { artifactDigest } from "../v2/bindings.js";
import { git } from "../v2/candidate.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { readTransactionalRun, writeRun } from "../v2/workflow-state.js";
import { replaceCheckSource } from "./fixtures/pi-check-process.js";
import { pilotFixture, reportPilot } from "./fixtures/pi-live-pilot.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

const privateMarker = "SYNTHETIC_CHECK_PRIVATE_LOG";
const checkSource = `import {test} from "node:test";
import assert from "node:assert/strict";
import {formatQuantity} from "../src/quantity.mjs";
test("${privateMarker}", () => {
  console.log("${privateMarker}");
  assert.equal(formatQuantity(undefined), "");
});
`;

/** Rewrites the pending fixture's actual check receipt to exercise stale approval refusal. */
async function checkBinding(directory: string, invocationId?: string) {
  const storage = await openRunStorage(join(directory, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    context,
  );
  try {
    const root = await harness.root(context);
    return await root.commit(async (tx) => {
      const run = await readTransactionalRun(tx, root.id);
      const evidence = run.attempts[0]?.checks[0];
      assert.ok(evidence);
      const previous = evidence.binding.invocationId;
      evidence.binding.invocationId = invocationId ?? "";
      await writeRun(tx, root.id, run);
      return previous;
    }, context);
  } finally {
    await harness.close(context);
  }
}

test("a real assertion schedules one native Repair that survives process loss before dispatch", async (t) => {
  const run = await recoveryProject(t, "durable-repair");
  replaceCheckSource(run.target, checkSource);
  const original = run.startRun(false, true);
  const marker = await event(original.marker);
  const killed = await event(original.done);
  assert.equal(killed.killed, true);
  assert.notEqual(killed.code, 0);
  assert.equal(run.provider.arrivals.length, 4);

  const resumed = await run.resume(marker.runId).done;
  assert.equal(resumed.code, 0, resumed.stderr);
  const accepted = reportOf(resumed.stdout);
  const [a, b] = accepted.attempts;
  assert.ok(a && b);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.repairTask, marker.repairTask);
  assert.equal(accepted.repairs, 1);
  assert.deepEqual(accepted.repairCause, {
    kind: "check_failure",
    digest: artifactDigest(a.checks),
  });
  assert.deepEqual(accepted.acceptance?.repairCause, accepted.repairCause);
  assert.equal(a.review, undefined);
  assert.equal(a.checks[0]?.outcome, "assertion_failed");
  assert.match(a.checks[0]?.stdout ?? "", /SYNTHETIC_CHECK_PRIVATE_LOG/u);
  assert.equal(b.candidate.binding.repairCauseDigest, accepted.repairCause?.digest);
  assert.equal(b.candidate.binding.parentDigest, a.candidate.digest);
  assert.notEqual(a.candidate.digest, b.candidate.digest);
  assert.equal(b.checks.length, 2);
  assert.ok(b.checks.every((check) => check.passed && check.digest === b.candidate.digest));
  assert.equal(b.review?.result?.decision, "approved");
  const repairPrompt = run.provider.requests.find((body) =>
    body.includes("confirmed independent check failure"),
  );
  assert.ok(repairPrompt);
  assert.doesNotMatch(repairPrompt, /SYNTHETIC_CHECK_PRIVATE_LOG|TAP version/u);
  assert.equal(run.provider.arrivals.length, 8);
  const replay = await run.resume(marker.runId).done;
  assert.equal(replay.stdout, resumed.stdout);
  assert.equal(run.provider.arrivals.length, 8);
});

test("check-triggered approval cannot dispatch past the existing submission ceiling", async (t) => {
  const run = await recoveryProject(t, "durable-repair", undefined, { maximumSubmissions: 4 });
  replaceCheckSource(run.target, checkSource);
  const parked = reportOf((await run.startRun(true).done).stdout);
  assert.equal(parked.repairs, 1);
  assert.ok(parked.pending?.kind === "approve-repair");
  assert.deepEqual(parked.pending.cause, parked.repairCause);
  const refused = await run.resume(parked.runId, parked.pending.token).done;
  assert.equal(refused.code, 1);
  const report = reportOf(refused.stdout);
  assert.deepEqual(report.pending, parked.pending);
  assert.deepEqual(report.decisions, []);
  assert.deepEqual(report.executions, []);
  assert.equal(report.budget.remaining, 0);
  assert.equal(run.provider.arrivals.length, 4);
});

test("an inconclusive pre-review receipt prevents a Repair charge even when another assertion failed", async (t) => {
  const run = await recoveryProject(t, "durable-repair");
  const { project } = run.target;
  const profile = join(project, "openspec", "harness.json");
  writeFileSync(
    profile,
    readFileSync(profile, "utf8").replace('"phase":"acceptance"', '"phase":"pre-review"'),
  );
  writeFileSync(
    join(project, "checks", "blank.test.mjs"),
    'import {test} from "node:test"; test("skip", {skip:true}, () => {});',
  );
  git(project, "add", "openspec/harness.json", "checks/blank.test.mjs");
  replaceCheckSource(run.target, checkSource);

  const result = await run.startRun(true).done;
  assert.equal(result.code, 1, result.stderr);
  const report = reportOf(result.stdout);
  assert.deepEqual(
    report.attempts[0]?.checks.map((check) => check.outcome),
    ["assertion_failed", "inconclusive"],
  );
  assert.equal(report.repairs, 0);
  assert.equal(report.repairCause, undefined);
  assert.equal(report.attempts[0]?.review, undefined);
  assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
  assert.equal(run.provider.arrivals.length, 4);
});

test("a fresh reviewer rejecting B cannot spend a second Repair after a failed check on A", async (t) => {
  const run = await recoveryProject(t, "repair-reject");
  replaceCheckSource(run.target, checkSource);
  const parked = reportOf((await run.startRun(true).done).stdout);
  assert.ok(parked.pending);
  const refused = await run.resume(parked.runId, "wrong-fixture-token").done;
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Incompatible or stale operator decision/u);
  assert.equal(run.provider.arrivals.length, 4);
  const result = await run.resume(parked.runId, parked.pending.token).done;
  assert.equal(result.code, 1, result.stderr);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "unverified");
  assert.equal(report.repairs, 1);
  assert.equal(report.executions.length, 1);
  assert.equal(report.attempts[0]?.review, undefined);
  assert.equal(report.attempts[1]?.review?.result?.decision, "changes_requested");
  assert.equal(report.reviewHandoff?.candidateDigest, report.attempts[1]?.candidate.digest);
  assert.match(report.reason ?? "", /Review rejected candidate B.*One repair spent.*Developer/u);
  assert.equal(report.repeatedFailure, undefined);
  assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
  assert.equal(run.provider.arrivals.length, 8);
});

test("synthetic subscription Repair receives the safe missing-wait assertion and needs bound approval", async (t) => {
  const run = await pilotFixture(t, "check", undefined, true);
  const initial = await run.start().done;
  assert.equal(initial.code, 1, initial.stderr);
  const waiting = reportPilot(initial.stdout);
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.attempts[0]?.review, undefined);
  assert.equal(waiting.attempts[0]?.checks[0]?.outcome, "assertion_failed");
  assert.equal(waiting.repairCause?.kind, "check_failure");
  assert.match(initial.stderr, /Repair cause: repair-approval-help assertion failed/u);
  assert.doesNotMatch(initial.stderr, /Review finding|TAP version|pending\.token/u);
  assert.equal(run.arrivals.length, 5);
  const dir = join(run.state, waiting.runId);
  const path = join(dir, "report.json");
  const original = reportOf(readFileSync(path, "utf8"));
  assert.ok(original.pending);
  const { token } = original.pending;
  assert.ok(!initial.stdout.includes(token) && !initial.stderr.includes(token));
  const previous = await checkBinding(dir);
  assert.equal((await run.resume(waiting.runId, token).done).code, 1);
  assert.equal(run.arrivals.length, 5);
  await checkBinding(dir, previous);

  const result = await run.resume(waiting.runId, token).done;
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const accepted = reportPilot(result.stdout);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.repairs, 1);
  assert.equal(accepted.attempts[0]?.review, undefined);
  assert.equal(accepted.attempts[1]?.review?.decision, "approved");
  assert.equal(accepted.attempts[1]?.checks[0]?.outcome, "passed");
  assert.deepEqual(accepted.repairCause, waiting.repairCause);
  assert.deepEqual(accepted.acceptance?.repairCause, waiting.repairCause);
  assert.equal(run.arrivals.length, 10);
  assert.match(result.stderr, /Review B: approved/u);
  assert.ok(!result.stderr.includes(token));
  const replay = await run.resume(waiting.runId).done;
  assert.equal(replay.stdout, result.stdout);
  assert.equal(run.arrivals.length, 10);
});
