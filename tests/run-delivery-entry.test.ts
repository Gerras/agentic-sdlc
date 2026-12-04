import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { digestRecord } from "../src/controller/runs/manifest-digest.js";
import { readStageMessage } from "../src/controller/workflow/messages.js";
import { writeFixture } from "./fixtures/intake-cli.js";
import {
  exportDelta,
  seedExisting,
  taskOne,
  tasksDocument,
  taskTwo,
} from "./fixtures/intake-export.js";
import {
  createRunFixture,
  deliveryEntryRows,
  resumeRun,
  runRows,
  startRun,
  statusRun,
} from "./fixtures/run-cli.js";

const readyTasks = tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false);

function deliveryEntry(output: object) {
  assert.ok("deliveryEntry" in output && isRecord(output.deliveryEntry));
  return output.deliveryEntry;
}

test("a fresh CLI resume commits a Plan entry from the sealed requirements", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, readyTasks);
  const key = "durable-plan-entry";
  const started = await startRun(fixture, key);
  const { runId, invocationId } = started;
  assert.partialDeepStrictEqual(started.output, {
    status: "ready",
    initialTaskIds: ["1.1"],
    policy: { policyPinned: true },
  });
  assert.equal(Object.hasOwn(started.output, "deliveryEntry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), []);

  const [pending] = runRows(fixture);
  assert.ok(typeof pending?.manifest_json === "string");
  const manifest: unknown = JSON.parse(pending.manifest_json);
  assert.ok(isRecord(manifest) && Array.isArray(manifest.scenarios));
  assert.ok(manifest.scenarios.length > 0);
  const digest = digestRecord({ scenarios: manifest.scenarios });

  const editedDelta = exportDelta.replace(
    "the export renders it as `0`",
    "the export renders it as `zero`",
  );
  assert.notEqual(editedDelta, exportDelta);
  writeFixture(fixture.changeRoot, {
    "specs/export/spec.md": editedDelta,
    "tasks.md": tasksDocument(undefined),
  });

  const committed = await resumeRun(fixture, runId);
  assert.equal(committed.transition, "committed");
  assert.equal(committed.dispatchStatus, "succeeded");
  const receipt = deliveryEntry(committed.output);
  const { attemptId } = readStageMessage(receipt.invocation);
  assert.notEqual(attemptId, invocationId);
  assert.deepEqual(receipt, {
    entryId: "plan",
    invocation: {
      version: 1,
      message: "invoke",
      runId,
      nodeId: "plan",
      attemptId,
      inputs: { requirements: { type: "requirements@1", digest } },
    },
  });

  const rows = deliveryEntryRows(fixture);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.ok(typeof row?.invocation_json === "string");
  const recordedInvocation: unknown = JSON.parse(row.invocation_json);
  assert.deepEqual(
    { ...row, invocation_json: recordedInvocation },
    {
      run_id: runId,
      cause_invocation_id: invocationId,
      entry_id: "plan",
      node_id: "plan",
      attempt_id: attemptId,
      invocation_json: receipt.invocation,
    },
  );

  const [replay, status, repeated] = await Promise.all([
    startRun(fixture, key),
    statusRun(fixture, runId),
    resumeRun(fixture, runId),
  ]);
  assert.equal(repeated.transition, "committed");
  for (const response of [replay, status, repeated]) {
    assert.equal(response.runId, runId);
    assert.equal(response.invocationId, invocationId);
    assert.deepEqual(deliveryEntry(response.output), receipt);
  }
  const dispatched = deliveryEntryRows(fixture);
  assert.deepEqual(
    dispatched.filter(({ entry_id }) => entry_id === "plan"),
    rows,
  );
  assert.partialDeepStrictEqual(
    dispatched.find(({ node_id }) => node_id === "implement"),
    {
      cause_invocation_id: attemptId,
      entry_id: null,
    },
  );
  assert.equal(runRows(fixture)[0]?.manifest_json, pending.manifest_json);
});

test("only explicit resume repairs a missing Plan entry for an observed intake", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, readyTasks);
  const key = "missing-plan-entry";
  const { runId, invocationId } = await startRun(fixture, key);
  // Seed the durable state left by a controller that completed intake without a successor.
  function saveObservation(taskId: string) {
    using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"));
    database.exec("BEGIN IMMEDIATE");
    database.prepare("UPDATE runs SET generation = 1 WHERE run_id = ?").run(runId);
    const observation = { status: "ready", initialTaskIds: [taskId] };
    database
      .prepare("UPDATE initial_intents SET status = 'succeeded', result_json = ? WHERE run_id = ?")
      .run(JSON.stringify({ kind: "succeeded", observation }), runId);
    database.exec("COMMIT");
  }
  saveObservation("1.2");
  const disagreeing = runRows(fixture);
  await assert.rejects(resumeRun(fixture, runId), /stored intake observation.*sealed intake/iu);
  assert.deepEqual(runRows(fixture), disagreeing);
  assert.deepEqual(deliveryEntryRows(fixture), []);

  saveObservation("1.1");
  const completed = runRows(fixture);
  for (const read of [() => statusRun(fixture, runId), () => startRun(fixture, key)]) {
    const response = await read();
    assert.equal(response.dispatchStatus, "succeeded");
    assert.equal(Object.hasOwn(response.output, "deliveryEntry"), false);
    assert.deepEqual(deliveryEntryRows(fixture), []);
    assert.deepEqual(runRows(fixture), completed);
  }

  const resumes = await Promise.all([resumeRun(fixture, runId), resumeRun(fixture, runId)]);
  const receipt = deliveryEntry(resumes[0].output);
  for (const resume of resumes) {
    assert.ok(resume.transition === "finished" || resume.transition === "committed");
    assert.equal(resume.invocationId, invocationId);
    assert.deepEqual(deliveryEntry(resume.output), receipt);
  }
  const dispatches = deliveryEntryRows(fixture);
  assert.equal(dispatches.filter(({ entry_id }) => entry_id === "plan").length, 1);
  const plansCommitted = dispatches.filter(({ node_id }) => node_id === "implement").length;
  assert.equal(
    resumes.filter(({ transition }) => transition === "committed").length,
    plansCommitted,
  );
  assert.deepEqual(deliveryEntry((await statusRun(fixture, runId)).output), receipt);
  assert.deepEqual(
    runRows(fixture).map((row) => ({ ...row })),
    [{ ...completed[0], generation: 1 + plansCommitted }],
  );
});

test("a ready run without sealed risk rules still completes intake without a Plan entry", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, readyTasks);
  const started = await startRun(fixture, "without-sealed-risk");
  assert.partialDeepStrictEqual(started.output, { status: "ready", initialTaskIds: ["1.1"] });

  const [pending] = runRows(fixture);
  assert.ok(typeof pending?.manifest_json === "string");
  const manifest: unknown = JSON.parse(pending.manifest_json);
  assert.ok(isRecord(manifest) && isRecord(manifest.policy));
  assert.ok(Object.hasOwn(manifest.policy, "riskPolicy"));
  const { digest: _digest, policy, ...inputs } = manifest;
  const { riskPolicy: _riskPolicy, ...oldPolicy } = policy;
  const historical = { ...inputs, policy: oldPolicy };
  const digest = digestRecord(historical);
  const manifestJson = JSON.stringify({ ...historical, digest });
  {
    using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"));
    database
      .prepare("UPDATE runs SET manifest_json = ? WHERE run_id = ?")
      .run(manifestJson, started.runId);
  }

  const committed = await resumeRun(fixture, started.runId);
  assert.equal(committed.transition, "committed");
  assert.equal(committed.dispatchStatus, "succeeded");
  assert.partialDeepStrictEqual(committed.output, {
    manifestDigest: digest,
    policy: { policyPinned: false },
  });
  assert.equal(Object.hasOwn(committed.output, "deliveryEntry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), []);

  const completed = runRows(fixture);
  assert.partialDeepStrictEqual(completed[0], { manifest_json: manifestJson, generation: 1 });
  const repeated = await resumeRun(fixture, started.runId);
  assert.equal(repeated.transition, "finished");
  assert.equal(repeated.invocationId, started.invocationId);
  assert.equal(Object.hasOwn(repeated.output, "deliveryEntry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), []);
  assert.deepEqual(runRows(fixture), completed);
});
