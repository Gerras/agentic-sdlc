import assert from "node:assert/strict";
import { isRecord } from "../../src/controller/intake/openspec.js";
import { DeliveryPort } from "../../src/controller/workflow/delivery-contracts.js";
import { readStageMessage } from "../../src/controller/workflow/messages.js";
import { RunStore, type StageCompletion } from "../../src/store/run-store.js";
import { sha256 } from "./run-implement.js";

/** Builds a different observation and updates its attachment, result and input digests. */
function conflictingCompletion(completion: StageCompletion): StageCompletion {
  const payload: unknown = JSON.parse(Buffer.from(completion.artifactBytes).toString("utf8"));
  assert.ok(isRecord(payload) && isRecord(payload.supportingEvidence));
  assert.ok(Array.isArray(payload.findings) && payload.findings.length === 1);
  const original: unknown = payload.findings[0];
  assert.ok(isRecord(original) && isRecord(original.evidence));
  const supportingEvidence = {
    ...payload.supportingEvidence,
    observation: "The missing quantity takes the same branch as stored zero.",
  };
  const evidence = {
    id: original.evidence.id,
    ref: { type: "review-evidence@1", digest: sha256(JSON.stringify(supportingEvidence)) },
  };
  const artifactBytes = Buffer.from(
    JSON.stringify({ ...payload, findings: [{ ...original, evidence }], supportingEvidence }),
  );
  const findings = { type: "review-findings@1", digest: sha256(artifactBytes) };
  return {
    artifactBytes,
    result: { ...completion.result, outputs: { [DeliveryPort.Findings]: findings } },
    successor: {
      ...completion.successor,
      inputs: { ...completion.successor.inputs, [DeliveryPort.Feedback]: findings },
    },
  };
}

const [, , database, message, mode] = process.argv;
assert.ok(database && message && (mode === "identical" || mode === "conflicting"));
const invocation = readStageMessage(JSON.parse(message));
assert.equal(invocation.message, "invoke");
const store = await RunStore.open(database);
try {
  const { completion } = await store.stages.readDeliveryStageHistory(invocation);
  assert.ok(completion);
  const submitted = mode === "identical" ? completion : conflictingCompletion(completion);
  const disposition = await store.stages.completeDeliverySuccessor(
    {
      runId: invocation.runId,
      attemptId: invocation.attemptId,
      generation: 0,
      ownerId: "prior-review-delivery",
      ownerPid: process.pid,
      grantDigest: "prior-grant",
    },
    submitted,
    () => {
      throw new Error("Replay must resolve before checking current grants");
    },
  );
  process.stdout.write(disposition);
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await store.close();
}
