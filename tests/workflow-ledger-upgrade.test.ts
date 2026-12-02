import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { intakeStage } from "../src/adapters/intake-role.js";
import { isRecord } from "../src/controller/intake/openspec.js";
import { runDatabasePath, stateDirectory } from "../src/controller/runs/local-state.js";
import { canonicalStartRequest, captureStartInputs } from "../src/controller/runs/manifest.js";
import { digestRecord } from "../src/controller/runs/manifest-digest.js";
import { restoreDeliveryWorkflow } from "../src/controller/workflow/restore.js";
import { RunStore } from "../src/store/run-store.js";
import { change } from "./fixtures/intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";
import { createRunFixture, resumeRun, runRows, startRun } from "./fixtures/run-cli.js";

function storedPin(manifestJson: string): unknown {
  const manifest: unknown = JSON.parse(manifestJson);
  assert.ok(isRecord(manifest));
  return manifest.workflow;
}

test("the CLI replays and completes a pending delivery v1 pin without rewriting it", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false));
  const { request: target, fingerprint } = await canonicalStartRequest({
    project: fixture.project,
    specRoot: fixture.specRoot,
    change,
  });
  const requestKey = "before-loop-headers";
  const runId = "b41de920-75be-4d09-8eab-0d6d5f3f067e";
  const invocationId = `${runId}:initial`;

  // Captured by pinDeliveryWorkflow(deliveryWorkflow) from beb2accd114a1e3674fd80a1e215ecdc820bf714.
  const legacyPin: unknown = JSON.parse(
    readFileSync(join("tests", "fixtures", "delivery-v1-pin.json"), "utf8"),
  );
  assert.ok(isRecord(legacyPin));
  assert.equal(
    digestRecord(legacyPin),
    "sha256:94dbae96d253fb0e0a36017398db3f395d39996f7a245ea85fc579c51be1eb11",
  );

  const { intake, manifest: captured } = await captureStartInputs(target);
  const { digest: _digest, ...inputs } = captured;
  const legacyInputs = {
    ...inputs,
    workflow: legacyPin,
    policy: { ...inputs.policy, workflowVersion: 1 },
  };
  const manifestDigest = digestRecord(legacyInputs);
  const manifestJson = JSON.stringify({ ...legacyInputs, digest: manifestDigest });
  const directory = stateDirectory(fixture.stateDir, fixture.project);
  const ledger = await RunStore.open(runDatabasePath(directory, fixture.project));
  try {
    const seed = await ledger.start(
      {
        ...target,
        requestKey,
        fingerprint,
        intakeJson: JSON.stringify(intake),
        manifestJson,
        initialStage: intakeStage,
      },
      () => runId,
    );
    assert.equal(seed.kind, "created");
  } finally {
    await ledger.close();
  }

  const before = runRows(fixture);
  assert.equal(before.length, 1);
  assert.partialDeepStrictEqual(before[0], {
    run_id: runId,
    request_key: requestKey,
    invocation_id: invocationId,
    manifest_json: manifestJson,
    status: "pending",
    generation: 0,
    result_json: null,
  });

  const replay = await startRun(fixture, requestKey);
  assert.partialDeepStrictEqual(replay, { runId, invocationId, dispatchStatus: "pending" });
  assert.partialDeepStrictEqual(replay.output, { manifestDigest });
  const pending = runRows(fixture);
  assert.deepEqual(pending, before);
  const replayedManifest = pending[0]?.manifest_json;
  assert.equal(replayedManifest, manifestJson);
  const persisted = storedPin(replayedManifest);
  assert.equal(JSON.stringify(persisted), JSON.stringify(legacyPin));
  // The intake observer does not restore the delivery pin during resume.
  assert.deepEqual(restoreDeliveryWorkflow(persisted), legacyPin);

  const firstResume = await resumeRun(fixture, runId);
  const succeeded = {
    runId,
    invocationId,
    reportPath: replay.reportPath,
    dispatchStatus: "succeeded",
  };
  assert.partialDeepStrictEqual(firstResume, { ...succeeded, transition: "committed" });
  const completed = runRows(fixture);
  assert.equal(completed.length, 1);
  assert.partialDeepStrictEqual(completed[0], {
    run_id: runId,
    invocation_id: invocationId,
    manifest_json: manifestJson,
    status: "succeeded",
    generation: 1,
    owner_id: null,
    owner_pid: null,
  });
  const result = completed[0]?.result_json;
  assert.equal(
    result,
    JSON.stringify({
      kind: "succeeded",
      observation: { status: "ready", initialTaskIds: ["1.1"] },
    }),
  );

  const secondResume = await resumeRun(fixture, runId);
  assert.partialDeepStrictEqual(secondResume, { ...succeeded, transition: "finished" });
  assert.deepEqual(runRows(fixture), completed);

  const fresh = await startRun(fixture, "with-loop-headers");
  assert.notEqual(fresh.runId, runId);
  const rows = runRows(fixture);
  assert.equal(rows.length, 2);
  const [unchanged, newRun] = rows;
  assert.deepEqual(unchanged, completed[0]);
  assert.ok(newRun && typeof newRun.manifest_json === "string");
  assert.partialDeepStrictEqual(newRun, { run_id: fresh.runId, status: "pending" });
  assert.partialDeepStrictEqual(storedPin(newRun.manifest_json), {
    graph: { id: "delivery", version: 2, loops: [{ id: "repair", header: "implement" }] },
  });
});
