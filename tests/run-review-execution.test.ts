import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../src/controller/intake/openspec.js";
import { readStageMessage, type StageInvocation } from "../src/controller/workflow/messages.js";
import { writeFixture } from "./fixtures/intake-cli.js";
import { deliveryEntryRows, resumeRun, runRows, statusRun } from "./fixtures/run-cli.js";
import { exportPath, runCli, sha256 } from "./fixtures/run-implement.js";
import { checkFlags, queueVerify, returnedReceipt } from "./fixtures/verify-cli-fault.js";

const loseReply = new URL("./fixtures/stage-commit-fault.js", import.meta.url).href;
const acceptanceFault = new URL("./fixtures/review-acceptance-fault.js", import.meta.url).href;
const replayCommand = fileURLToPath(new URL("./fixtures/replay-review-result.js", import.meta.url));
const missingScenario = "export#Write%20blank/Missing%20quantity";

/** Produces passing Verify evidence through the CLI and leaves the bound Review pending. */
async function queueReview(t: TestContext, key: string, checkContext?: string) {
  const { fixture, runId } = await queueVerify(t, key);
  const { command, preload } = checkFlags(checkContext);
  const verified = returnedReceipt(runCli(fixture, runId, command, preload));
  assert.equal(verified.transition, "committed");
  assert.ok(isRecord(verified.deliveryVerification));
  const review = readStageMessage(verified.deliveryVerification.successor);
  assert.equal(review.message, "invoke");
  assert.equal(review.nodeId, "review");
  assert.equal(review.inputs.evidence?.type, "check-evidence@1");
  assert.equal(Object.hasOwn(verified, "deliveryReview"), false);
  return { fixture, runId, review, verification: verified.deliveryVerification };
}

/** Reads the review result and artifact bytes directly from the ledger after the CLI exits. */
function reviewRows(path: string) {
  using database = new DatabaseSync(path, { readOnly: true });
  return database
    .prepare(`
    SELECT attempt_id, result_json, artifact_digest, bytes
    FROM workflow_stage_results
    JOIN workflow_dispatch_intents USING (run_id, attempt_id)
    JOIN workflow_artifacts ON digest = artifact_digest
    WHERE node_id = 'review'
  `)
    .all();
}

/** Submits a saved result again in a process independent of the CLI that accepted it. */
function replay(path: string, review: StageInvocation, mode: "identical" | "conflicting") {
  const result = spawnSync(process.execPath, [replayCommand, path, JSON.stringify(review), mode], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.ifError(result.error);
  return result;
}

test("a stopped Review commit resumes at one charged repair and rejects a conflicting replay", async (t) => {
  const { fixture, runId, review, verification } = await queueReview(t, "review-after-commit");
  const path = join(fixture.stateDir, "runs.sqlite");
  const before = await statusRun(fixture, runId);
  const userSource = "export const userEdit = true;\n";
  writeFixture(fixture.project, { [exportPath]: userSource });
  unlinkSync(before.reportPath);
  const stopped = runCli(fixture, runId, ["resume"], ["--import", loseReply]);
  assert.equal(stopped.status, 73, stopped.stderr);
  assert.equal(stopped.stdout, "");

  const accepted = reviewRows(path);
  assert.equal(accepted.length, 1);
  const committedRun = runRows(fixture);
  const rows = deliveryEntryRows(fixture);
  const repairs = rows.filter(
    ({ cause_invocation_id }) => cause_invocation_id === review.attemptId,
  );
  assert.equal(repairs.length, 1);
  assert.equal(rows.length, 5);

  const recovered = await resumeRun(fixture, runId);
  assert.equal(recovered.transition, "finished");
  assert.equal(recovered.runId, runId);
  assert.equal(recovered.reportPath, before.reportPath);
  assert.ok(readFileSync(before.reportPath, "utf8").includes(runId));
  assert.ok("deliveryReview" in recovered.output && isRecord(recovered.output.deliveryReview));
  assert.ok("deliveryVerification" in recovered.output);
  assert.deepEqual(recovered.output.deliveryVerification, verification);
  const receipt = recovered.output.deliveryReview;
  assert.equal(receipt.repairTraversals, 1);
  const result = readStageMessage(receipt.result);
  assert.equal(result.message, "result");
  assert.partialDeepStrictEqual(result, {
    runId,
    nodeId: "review",
    attemptId: review.attemptId,
    outcome: "changes_requested",
  });
  const findings = result.outputs.findings;
  assert.equal(findings?.type, "review-findings@1");
  const artifact = accepted[0];
  assert.ok(artifact?.bytes instanceof Uint8Array);
  assert.equal(sha256(artifact.bytes), findings.digest);
  assert.equal(artifact.artifact_digest, findings.digest);
  assert.ok(typeof artifact.result_json === "string");
  assert.deepEqual(readStageMessage(JSON.parse(artifact.result_json)), result);
  const payload: unknown = JSON.parse(Buffer.from(artifact.bytes).toString("utf8"));
  assert.ok(isRecord(payload) && isRecord(payload.supportingEvidence));
  const evidence = payload.supportingEvidence;
  assert.partialDeepStrictEqual(evidence, {
    scenarioId: missingScenario,
    candidateDigest: review.inputs.candidate?.digest,
  });
  assert.ok(typeof evidence.observation === "string");
  assert.match(evidence.observation, /missing quantity renders as "0" instead of a blank cell/);
  assert.deepEqual(payload, {
    requirementsDigest: review.inputs.requirements?.digest,
    planDigest: review.inputs.plan?.digest,
    checkEvidenceDigest: review.inputs.evidence?.digest,
    findings: [
      {
        id: "missing-value",
        scenarioId: missingScenario,
        candidateDigest: review.inputs.candidate?.digest,
        evidence: {
          id: "missing-value-diff",
          ref: { type: "review-evidence@1", digest: sha256(JSON.stringify(evidence)) },
        },
      },
    ],
    supportingEvidence: evidence,
  });

  const successor = readStageMessage(receipt.successor);
  assert.equal(successor.message, "invoke");
  assert.equal(successor.nodeId, "implement");
  assert.equal(successor.runId, runId);
  assert.notEqual(successor.attemptId, review.attemptId);
  assert.deepEqual(
    { ...successor.inputs },
    {
      requirements: review.inputs.requirements,
      plan: review.inputs.plan,
      candidate: review.inputs.candidate,
      feedback: findings,
    },
  );
  const repair = repairs[0];
  assert.equal(repair?.attempt_id, successor.attemptId);
  assert.ok(typeof repair?.invocation_json === "string");
  assert.deepEqual(readStageMessage(JSON.parse(repair.invocation_json)), successor);

  const duplicate = replay(path, review, "identical");
  assert.equal(duplicate.status, 0, duplicate.stderr);
  assert.equal(duplicate.stdout, "replayed");
  const conflict = replay(path, review, "conflicting");
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /Conflicting Review result replay/);
  const resumed = await resumeRun(fixture, runId);
  assert.equal(resumed.transition, "finished");
  assert.partialDeepStrictEqual(resumed.output, { deliveryReview: receipt });
  assert.partialDeepStrictEqual((await statusRun(fixture, runId)).output, {
    deliveryReview: receipt,
  });
  assert.deepEqual(reviewRows(path), accepted);
  assert.deepEqual(deliveryEntryRows(fixture), rows);
  assert.deepEqual(runRows(fixture), committedRun);
  assert.equal(readFileSync(join(fixture.project, exportPath), "utf8"), userSource);
});

test("a queued Review is held when policy changes before dispatch", async (t) => {
  const { fixture, runId } = await queueReview(t, "review-dispatch-policy", "fixture-pass");
  const decision = runCli(fixture, runId, [
    "decide",
    "--task",
    "1.1",
    "--kind",
    "escalate",
    "--reason",
    "Hold queued Review",
  ]);
  assert.equal(decision.status, 0, decision.stderr);
  const pending = deliveryEntryRows(fixture);
  const before = runRows(fixture);
  const held = await resumeRun(fixture, runId);
  assert.equal(held.transition, "blocked");
  assert.equal(Object.hasOwn(held.output, "reviewRetry"), false);
  assert.deepEqual(runRows(fixture), before);
  assert.deepEqual(deliveryEntryRows(fixture), pending);
  assert.deepEqual(reviewRows(join(fixture.stateDir, "runs.sqlite")), []);
});

test("a grant withdrawn before Review acceptance leaves its repair allowance untouched", async (t) => {
  const { fixture, runId } = await queueReview(t, "review-acceptance-policy", "fixture-pass");
  const pending = deliveryEntryRows(fixture);
  const blocked = returnedReceipt(
    runCli(fixture, runId, ["resume"], ["--import", acceptanceFault]),
  );
  assert.equal(blocked.transition, "blocked");
  assert.equal(Object.hasOwn(blocked, "deliveryReview"), false);
  assert.equal(Object.hasOwn(blocked, "reviewRetry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), pending);
  assert.deepEqual(reviewRows(join(fixture.stateDir, "runs.sqlite")), []);
  assert.equal(runRows(fixture)[0]?.owner_id, null);
  assert.equal((await resumeRun(fixture, runId)).transition, "blocked");
});

test("a failed repair insert rolls back the Review result and leaves one retryable invocation", async (t) => {
  const { fixture, runId } = await queueReview(t, "review-repair-rollback", "fixture-pass");
  const path = join(fixture.stateDir, "runs.sqlite");
  const pending = deliveryEntryRows(fixture);
  using database = new DatabaseSync(path);
  const artifacts = database.prepare("SELECT digest FROM workflow_artifacts ORDER BY digest");
  const before = artifacts.all();
  database.exec(`
    CREATE TRIGGER reject_repair BEFORE INSERT ON workflow_dispatch_intents
    WHEN NEW.node_id = 'implement'
    BEGIN SELECT RAISE(ABORT, 'Cannot insert fixture repair'); END
  `);
  const declined = runCli(fixture, runId, ["resume"]);
  assert.equal(declined.status, 1);
  assert.match(declined.stderr, /workflowDispatchIntent\.create\(\)/);
  assert.deepEqual(reviewRows(path), []);
  assert.deepEqual(deliveryEntryRows(fixture), pending);
  assert.deepEqual(artifacts.all(), before);
  assert.equal(runRows(fixture)[0]?.owner_id, null);

  database.exec("DROP TRIGGER reject_repair");
  const retried = await resumeRun(fixture, runId);
  assert.equal(retried.transition, "committed");
  assert.partialDeepStrictEqual(retried.output, { deliveryReview: { repairTraversals: 1 } });
  assert.equal(reviewRows(path).length, 1);
  assert.equal(deliveryEntryRows(fixture).length, pending.length + 1);
  assert.equal(artifacts.all().length, before.length + 1);
});
