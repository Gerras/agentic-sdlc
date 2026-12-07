import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { readStageMessage } from "../src/controller/workflow/messages.js";
import { writeFixture } from "./fixtures/intake-cli.js";
import { deliveryEntryRows, resumeRun, runRows, statusRun } from "./fixtures/run-cli.js";
import {
  baseSource,
  checkpointRows,
  exportPath,
  runCli,
  sha256,
} from "./fixtures/run-implement.js";
import { queueReview, reviewRows } from "./fixtures/run-review.js";
import { checkFlags, returnedReceipt } from "./fixtures/verify-cli-fault.js";

const loseReply = new URL("./fixtures/stage-commit-fault.js", import.meta.url).href;
const restoreBase = new URL("./fixtures/repair-revert-preload.js", import.meta.url).href;
const repairedSource = baseSource.replace(
  'return "";',
  'return quantity === undefined ? "" : String(quantity);',
);

test("repair resumes the accepted Review once and seals candidate B with fresh Verify pending", async (t) => {
  const { fixture, runId, review, verification } = await queueReview(t, "repair-after-review");
  const reviewed = await resumeRun(fixture, runId);
  assert.equal(reviewed.transition, "committed");
  assert.ok("deliveryReview" in reviewed.output && isRecord(reviewed.output.deliveryReview));
  const reviewReceipt = reviewed.output.deliveryReview;
  assert.equal(reviewReceipt.repairTraversals, 1);
  const repair = readStageMessage(reviewReceipt.successor);
  assert.equal(repair.message, "invoke");
  const path = join(fixture.stateDir, "runs.sqlite");
  const acceptedReview = reviewRows(path);
  const userSource = "export const userEdit = true;\n";
  writeFixture(fixture.project, { [exportPath]: userSource });
  const stopped = runCli(fixture, runId, ["resume"], ["--import", loseReply]);
  assert.equal(stopped.status, 73, stopped.stderr);
  assert.equal(stopped.stdout, "");

  const recovered = await resumeRun(fixture, runId);
  assert.equal(recovered.transition, "finished");
  assert.equal(recovered.runId, runId);
  assert.partialDeepStrictEqual(recovered.output, {
    deliveryReview: reviewReceipt,
    deliveryVerification: verification,
  });
  assert.ok("deliveryRepair" in recovered.output && isRecord(recovered.output.deliveryRepair));
  const receipt = recovered.output.deliveryRepair;
  const result = readStageMessage(receipt.result);
  assert.equal(result.message, "result");
  assert.partialDeepStrictEqual(result, {
    runId,
    nodeId: "implement",
    outcome: "implemented",
    attemptId: repair.attemptId,
  });
  const candidate = result.outputs.candidate;
  assert.equal(candidate?.type, "candidate@1");
  assert.notEqual(candidate.digest, review.inputs.candidate?.digest);

  const successor = readStageMessage(receipt.successor);
  assert.equal(successor.message, "invoke");
  assert.equal(successor.nodeId, "verify");
  assert.deepEqual(
    { ...successor.inputs },
    {
      requirements: repair.inputs.requirements,
      plan: repair.inputs.plan,
      candidate,
    },
  );
  const dispatches = deliveryEntryRows(fixture);
  assert.equal(dispatches.length, 6);
  assert.deepEqual(
    dispatches
      .filter(({ cause_invocation_id }) => cause_invocation_id === repair.attemptId)
      .map(({ attempt_id }) => attempt_id),
    [successor.attemptId],
  );
  assert.deepEqual(reviewRows(path), acceptedReview);
  using database = new DatabaseSync(path, { readOnly: true });
  const row = database
    .prepare(`
    SELECT artifact_digest, bytes FROM workflow_stage_results
    JOIN workflow_artifacts ON digest = artifact_digest
    WHERE run_id = ? AND attempt_id = ?
  `)
    .get(runId, repair.attemptId);
  assert.ok(row?.bytes instanceof Uint8Array);
  assert.equal(row.artifact_digest, candidate.digest);
  assert.equal(sha256(row.bytes), candidate.digest);
  const payload: unknown = JSON.parse(Buffer.from(row.bytes).toString("utf8"));
  assert.partialDeepStrictEqual(payload, {
    planDigest: repair.inputs.plan?.digest,
    edits: [{ path: exportPath, beforeDigest: sha256(baseSource), contents: repairedSource }],
  });
  assert.equal(
    database
      .prepare(`
    SELECT attempt_id FROM workflow_stage_results WHERE run_id = ? AND attempt_id = ?
  `)
      .get(runId, successor.attemptId),
    undefined,
  );
  assert.partialDeepStrictEqual((await statusRun(fixture, runId)).output, {
    deliveryRepair: receipt,
  });
  assert.deepEqual(deliveryEntryRows(fixture), dispatches);
  assert.equal(readFileSync(join(fixture.project, exportPath), "utf8"), userSource);
});

test("repair can restore the Git base and recover its pending Verify after restart", async (t) => {
  const { fixture, runId } = await queueReview(t, "repair-restores-base", {
    checkContext: "fixture-pass",
  });
  assert.equal((await resumeRun(fixture, runId)).transition, "committed");
  const committed = returnedReceipt(runCli(fixture, runId, ["resume"], ["--import", restoreBase]));
  assert.equal(committed.transition, "committed");
  const repair = committed.deliveryRepair;
  assert.ok(isRecord(repair));
  const verify = readStageMessage(repair.successor);
  assert.equal(verify.message, "invoke");
  assert.equal(verify.nodeId, "verify");
  const checkpoint = checkpointRows(fixture);
  const artifact = checkpoint.artifacts.find(
    ({ digest }) => digest === verify.inputs.candidate?.digest,
  );
  assert.ok(artifact?.bytes instanceof Uint8Array);
  assert.partialDeepStrictEqual(JSON.parse(Buffer.from(artifact.bytes).toString("utf8")), {
    edits: [{ path: exportPath, beforeDigest: sha256(baseSource), contents: baseSource }],
  });

  const recovered = await resumeRun(fixture, runId);
  assert.equal(recovered.transition, "finished");
  assert.equal(recovered.runId, runId);
  assert.partialDeepStrictEqual(recovered.output, { deliveryRepair: repair });
  const { command, preload } = checkFlags("fixture-pass");
  const held = returnedReceipt(runCli(fixture, runId, command, preload));
  assert.equal(held.transition, "blocked");
  assert.equal(Object.hasOwn(held, "deliveryRepairVerification"), false);
  assert.deepEqual(checkpointRows(fixture), checkpoint);
});

test("escalation before repair preserves its pending invocation and the original traversal", async (t) => {
  const { fixture, runId } = await queueReview(t, "repair-policy-blocked", {
    checkContext: "fixture-pass",
  });
  assert.equal((await resumeRun(fixture, runId)).transition, "committed");
  const pending = deliveryEntryRows(fixture);
  const decision = runCli(fixture, runId, [
    "decide",
    "--task",
    "1.1",
    "--kind",
    "escalate",
    "--reason",
    "Hold pending repair",
  ]);
  assert.equal(decision.status, 0, decision.stderr);
  const before = runRows(fixture);
  const held = await resumeRun(fixture, runId);
  assert.equal(held.transition, "blocked");
  assert.partialDeepStrictEqual(held.output, { deliveryReview: { repairTraversals: 1 } });
  assert.equal(Object.hasOwn(held.output, "deliveryRepair"), false);
  assert.deepEqual(deliveryEntryRows(fixture), pending);
  assert.deepEqual(runRows(fixture), before);
});
