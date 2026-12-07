import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { readStageMessage } from "../src/controller/workflow/messages.js";
import { deliveryEntryRows, resumeRun, statusRun } from "./fixtures/run-cli.js";
import { runCli } from "./fixtures/run-implement.js";
import { queueReview } from "./fixtures/run-review.js";
import { checkFlags, resumeWithFault, returnedReceipt } from "./fixtures/verify-cli-fault.js";

const legacyEvidence = new URL(
  "./fixtures/verify-docker-preload.js?fault=legacy-evidence",
  import.meta.url,
).href;

for (const { name, legacy } of [
  { name: "recorded expectation", legacy: false },
  { name: "original definition", legacy: true },
]) {
  test(`the repaired check with ${name} survives an installed test-count change`, async (t) => {
    const { fixture, runId } = await queueReview(t, `repair-evidence-${legacy}`, {
      checkContext: "fixture-pass",
    });
    assert.equal((await resumeRun(fixture, runId)).transition, "committed");
    assert.equal((await resumeRun(fixture, runId)).transition, "committed");
    const { command, preload } = checkFlags("fixture-pass");
    if (legacy) {
      preload.push("--import", legacyEvidence);
    }
    const verified = returnedReceipt(runCli(fixture, runId, command, preload));
    assert.equal(verified.transition, "committed");
    const verification = verified.deliveryRepairVerification;
    assert.ok(isRecord(verification));
    const result = readStageMessage(verification.result);
    assert.equal(result.message, "result");
    const evidence = result.outputs.evidence;
    assert.ok(evidence);
    using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"), { readOnly: true });
    const artifact = database
      .prepare("SELECT bytes FROM workflow_artifacts WHERE digest = ?")
      .get(evidence.digest);
    assert.ok(artifact?.bytes instanceof Uint8Array);
    const payload: unknown = JSON.parse(Buffer.from(artifact.bytes).toString("utf8"));
    assert.ok(isRecord(payload));
    assert.equal(payload.expectedTests, legacy ? undefined : 2);
    assert.equal(payload.tests, 2);

    assert.equal((await resumeRun(fixture, runId)).transition, "committed");
    const { output } = await statusRun(fixture, runId);
    assert.ok("deliveryRepairReview" in output && isRecord(output.deliveryRepairReview));
    const approval = output.deliveryRepairReview;
    const proposedAccept = readStageMessage(approval.successor);
    assert.equal(proposedAccept.nodeId, "accept");
    const dispatches = deliveryEntryRows(fixture);

    const recovered = returnedReceipt(resumeWithFault({ fixture, runId }, "upgrade"));
    assert.equal(recovered.runId, runId);
    assert.deepEqual(recovered.deliveryRepairVerification, verification);
    assert.deepEqual(recovered.deliveryRepairReview, approval);
    assert.equal(Object.hasOwn(recovered, "deliveryAcceptance"), false);
    assert.deepEqual(deliveryEntryRows(fixture), dispatches);
  });
}
