import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { isRecord } from "../../src/controller/intake/openspec.js";
import { readStageMessage } from "../../src/controller/workflow/messages.js";
import { queueImplement, runCli } from "./run-implement.js";
import { checkFlags, returnedReceipt } from "./verify-cli-fault.js";

/** Configures the Review fixture's risk, check boundary and optional corrected producer. */
type ReviewFixtureOptions = {
  checkContext?: string;
  risk?: "low" | "medium";
  correctedCandidate?: true;
};

const corrected = ["--import", new URL("./corrected-export-preload.js", import.meta.url).href];

/** Produces passing Verify evidence through the CLI and leaves the bound Review pending. */
export async function queueReview(
  t: TestContext,
  key: string,
  { checkContext, risk = "medium", correctedCandidate }: ReviewFixtureOptions = {},
) {
  const {
    fixture,
    started: { runId },
    git,
    revision,
  } = await queueImplement(t, key, { risk });
  const producer = correctedCandidate === true ? corrected : [];
  const implemented = returnedReceipt(runCli(fixture, runId, ["resume"], producer));
  assert.equal(implemented.transition, "committed");
  const { command, preload } = checkFlags(checkContext);
  const verified = returnedReceipt(runCli(fixture, runId, command, [...producer, ...preload]));
  assert.equal(verified.transition, "committed");
  assert.ok(isRecord(verified.deliveryVerification));
  const review = readStageMessage(verified.deliveryVerification.successor);
  assert.equal(review.message, "invoke");
  assert.equal(review.nodeId, "review");
  assert.equal(review.inputs.evidence?.type, "check-evidence@1");
  assert.equal(Object.hasOwn(verified, "deliveryReview"), false);
  return { fixture, runId, review, verification: verified.deliveryVerification, git, revision };
}

/** Reads the review result and artifact bytes directly from the ledger after the CLI exits. */
export function reviewRows(path: string) {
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
