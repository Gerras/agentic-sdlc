import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { readStageMessage } from "../src/controller/workflow/messages.js";
import { writeFixture } from "./fixtures/intake-cli.js";
import { blank, zero } from "./fixtures/intake-export.js";
import { reproducePatch } from "./fixtures/reproduce-export-patch.js";
import { deliveryEntryRows, resumeRun, runRows, statusRun } from "./fixtures/run-cli.js";
import { exportPath, runCli, sha256 } from "./fixtures/run-implement.js";
import { queueReview } from "./fixtures/run-review.js";
import { checkFlags, resumeWithFault, returnedReceipt } from "./fixtures/verify-cli-fault.js";

const loseReply = new URL("./fixtures/stage-commit-fault.js", import.meta.url).href;

/** Decodes the ledger result and queued invocation returned by the CLI. */
function receipt(value: unknown, field: string) {
  assert.ok(isRecord(value));
  const pair = value[field];
  assert.ok(isRecord(pair));
  const result = readStageMessage(pair.result);
  const successor = readStageMessage(pair.successor);
  assert.equal(result.message, "result");
  assert.equal(successor.message, "invoke");
  return { result, successor };
}

/** Checks the artifact digest before decoding the bytes used in the handoff. */
function readArtifact(database: DatabaseSync, digest: string): unknown {
  const row = database.prepare("SELECT bytes FROM workflow_artifacts WHERE digest = ?").get(digest);
  assert.ok(row?.bytes instanceof Uint8Array);
  assert.equal(sha256(row.bytes), digest);
  return JSON.parse(Buffer.from(row.bytes).toString("utf8"));
}

/** Extracts the terminal receipt from either a resume or status response. */
function acceptanceReceipt(output: unknown) {
  assert.ok(isRecord(output) && isRecord(output.deliveryAcceptance));
  return output.deliveryAcceptance;
}

test("accepts candidate B once after fresh Verify and Review and recovers its reproducible patch", async (t) => {
  const queued = await queueReview(t, "verify-and-review-repair");
  const { fixture, runId, review, verification, revision } = queued;
  const originalEvidence = readStageMessage(verification.result);
  assert.equal(originalEvidence.message, "result");
  assert.equal((await resumeRun(fixture, runId)).transition, "committed");
  const repaired = await resumeRun(fixture, runId);
  assert.equal(repaired.transition, "committed");
  const { successor: verifyB } = receipt(repaired.output, "deliveryRepair");
  const candidate = verifyB.inputs.candidate;
  assert.equal(candidate?.type, "candidate@1");
  assert.notEqual(candidate.digest, review.inputs.candidate?.digest);

  const privateMarker = "agentic-sdlc-private-checkout-marker";
  const checkout = `throw new Error("${privateMarker}");\n`;
  writeFixture(fixture.project, { [exportPath]: checkout });
  const { command, preload } = checkFlags();
  const verified = returnedReceipt(runCli(fixture, runId, command, preload));
  assert.equal(verified.transition, "committed");
  assert.equal(Object.hasOwn(verified, "deliveryRepairReview"), false);
  const { result: checkResult, successor: reviewB } = receipt(
    verified,
    "deliveryRepairVerification",
  );
  assert.equal(checkResult.attemptId, verifyB.attemptId);
  assert.equal(checkResult.outcome, "passed");
  const evidence = checkResult.outputs.evidence;
  assert.equal(evidence?.type, "check-evidence@1");
  assert.notEqual(evidence.digest, originalEvidence.outputs.evidence?.digest);
  assert.equal(reviewB.nodeId, "review");
  assert.notEqual(reviewB.attemptId, review.attemptId);
  assert.deepEqual({ ...reviewB.inputs }, { ...verifyB.inputs, evidence });

  const stopped = runCli(fixture, runId, ["resume"], ["--import", loseReply]);
  assert.equal(stopped.status, 73, stopped.stderr);
  assert.equal(stopped.stdout, "");
  const rows = deliveryEntryRows(fixture);
  const run = runRows(fixture);
  const recovered = await statusRun(fixture, runId);
  assert.equal(recovered.runId, runId);
  const { result: reviewResult, successor: accept } = receipt(
    recovered.output,
    "deliveryRepairReview",
  );
  assert.equal(reviewResult.attemptId, reviewB.attemptId);
  assert.equal(reviewResult.outcome, "approved");
  const approval = reviewResult.outputs.approval;
  assert.equal(approval?.type, "review-approval@1");
  assert.equal(accept.nodeId, "accept");
  assert.deepEqual({ ...accept.inputs }, { ...reviewB.inputs, approval });
  assert.equal(rows.length, 8);
  assert.deepEqual(
    rows
      .filter(({ cause_invocation_id }) => cause_invocation_id === reviewB.attemptId)
      .map(({ attempt_id }) => attempt_id),
    [accept.attemptId],
  );
  assert.partialDeepStrictEqual(recovered.output, { deliveryReview: { repairTraversals: 1 } });

  using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"), { readOnly: true });
  const passed = readArtifact(database, evidence.digest);
  assert.partialDeepStrictEqual(passed, {
    definition: { file: "export-zero-and-blank.test.mjs" },
    candidateDigest: candidate.digest,
    planDigest: verifyB.inputs.plan?.digest,
    requirementsDigest: verifyB.inputs.requirements?.digest,
    exitCode: 0,
    tests: 2,
    passed: 2,
    skipped: 0,
  });
  assert.deepEqual(readArtifact(database, approval.digest), {
    candidateDigest: candidate.digest,
    planDigest: verifyB.inputs.plan?.digest,
    requirementsDigest: verifyB.inputs.requirements?.digest,
    checkEvidenceDigest: evidence.digest,
    scenarioIds: [zero, blank],
  });
  const accepted = database.prepare(
    "SELECT attempt_id FROM workflow_stage_results WHERE run_id = ? AND attempt_id = ?",
  );
  assert.ok(accepted.get(runId, reviewB.attemptId));
  assert.equal(accepted.get(runId, accept.attemptId), undefined);
  assert.deepEqual(deliveryEntryRows(fixture), rows);
  assert.deepEqual(runRows(fixture), run);

  const staleCheck = returnedReceipt(resumeWithFault({ fixture, runId }, "upgrade"));
  assert.equal(staleCheck.transition, "blocked");
  assert.equal(Object.hasOwn(staleCheck, "deliveryAcceptance"), false);
  assert.equal(accepted.get(runId, accept.attemptId), undefined);
  assert.deepEqual(runRows(fixture), run);

  const interrupted = runCli(fixture, runId, ["resume"], ["--import", loseReply]);
  assert.equal(interrupted.status, 73, interrupted.stderr);
  assert.equal(interrupted.stdout, "");
  assert.ok(accepted.get(runId, accept.attemptId));
  assert.deepEqual(deliveryEntryRows(fixture), rows);
  const patchPath = join(dirname(recovered.reportPath), "candidate.patch");
  assert.equal(existsSync(patchPath), false);
  assert.match(readFileSync(recovered.reportPath, "utf8"), /Delivery verification is pending/);

  const completed = await resumeRun(fixture, runId);
  assert.equal(completed.transition, "finished");
  assert.equal(completed.runId, runId);
  const delivery = acceptanceReceipt(completed.output);
  const result = readStageMessage(delivery.result);
  assert.equal(result.message, "result");
  assert.partialDeepStrictEqual(result, {
    nodeId: "accept",
    attemptId: accept.attemptId,
    outcome: "accepted",
  });
  const artifact = result.outputs.acceptance;
  assert.equal(artifact?.type, "acceptance@1");
  const patch = readFileSync(patchPath, "utf8");
  const patchDigest = sha256(patch);
  assert.partialDeepStrictEqual(delivery, {
    baseRevision: revision,
    patchPath,
    patchDigest,
    reviewAttemptId: reviewB.attemptId,
    verifiedScenarioIds: [zero, blank],
    inputs: { ...accept.inputs },
  });
  assert.partialDeepStrictEqual(readArtifact(database, artifact.digest), { patch, patchDigest });
  const report = readFileSync(completed.reportPath, "utf8");
  assert.ok(report.includes(`[candidate.patch](candidate.patch) (${patchDigest})`));
  assert.ok(report.includes(evidence.digest) && report.includes(approval.digest));
  assert.ok(report.includes(`- Verified: ${zero}`) && report.includes(`- Verified: ${blank}`));
  assert.match(report, /- Unverified:/u);
  for (const contents of [report, patch, JSON.stringify(delivery)]) {
    assert.equal(contents.includes(privateMarker), false);
  }

  const afterCommit = runRows(fixture);
  const resultCount = database.prepare("SELECT count(*) AS total FROM workflow_stage_results");
  assert.equal(resultCount.get()?.total, 8);
  unlinkSync(patchPath);
  unlinkSync(completed.reportPath);
  const replayed = await resumeRun(fixture, runId);
  assert.equal(replayed.transition, "finished");
  assert.deepEqual(acceptanceReceipt(replayed.output), delivery);
  const patchTime = statSync(patchPath).mtimeMs;
  assert.deepEqual(acceptanceReceipt((await statusRun(fixture, runId)).output), delivery);
  assert.equal(statSync(patchPath).mtimeMs, patchTime);
  assert.equal(readFileSync(patchPath, "utf8"), patch);
  assert.equal(readFileSync(completed.reportPath, "utf8"), report);
  assert.equal(resultCount.get()?.total, 8);
  assert.deepEqual(deliveryEntryRows(fixture), rows);
  assert.deepEqual(runRows(fixture), afterCommit);

  const source = await reproducePatch(queued, patchPath);
  const savedCandidate = readArtifact(database, candidate.digest);
  assert.partialDeepStrictEqual(savedCandidate, { edits: [{ contents: source }] });
  assert.equal(readFileSync(join(fixture.project, exportPath), "utf8"), checkout);
});
