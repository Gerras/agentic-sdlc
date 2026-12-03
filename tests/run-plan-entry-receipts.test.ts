import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { digestRecord } from "../src/controller/runs/manifest-digest.js";
import { readStageMessage } from "../src/controller/workflow/messages.js";
import { writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";
import {
  createRunFixture,
  deliveryEntryRows,
  resumeRun,
  runRows,
  startRun,
} from "./fixtures/run-cli.js";

const firstTask = "1.1";
const readyTasks = tasksDocument({ [firstTask]: taskOne, "1.2": taskTwo }, false);

async function assertRepeatedResumeRejected(
  fixture: ReturnType<typeof createRunFixture>,
  runId: string,
  diagnostic: RegExp,
) {
  const entries = deliveryEntryRows(fixture);
  assert.equal(entries.length, 1);
  const completed = runRows(fixture);
  for (let retry = 0; retry < 2; retry += 1) {
    await assert.rejects(resumeRun(fixture, runId), diagnostic);
    assert.deepEqual(deliveryEntryRows(fixture), entries);
    assert.deepEqual(runRows(fixture), completed);
  }
}

test("fresh CLI resume rejects a protocol-valid Plan receipt with the wrong requirements", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, readyTasks);
  const { runId } = await startRun(fixture, "incorrect-plan-requirements");
  const committed = await resumeRun(fixture, runId);
  assert.equal(committed.transition, "committed");

  const [entry] = deliveryEntryRows(fixture);
  assert.ok(typeof entry?.invocation_json === "string");
  const message: unknown = JSON.parse(entry.invocation_json);
  const invocation = readStageMessage(message);
  assert.equal(invocation.message, "invoke");
  const requirements = invocation.inputs.requirements;
  assert.ok(requirements);
  const digest = digestRecord({ scenarios: [] });
  assert.notEqual(requirements.digest, digest);
  const wrong = readStageMessage({
    ...invocation,
    inputs: { ...invocation.inputs, requirements: { ...requirements, digest } },
  });
  const wrongJson = JSON.stringify(wrong);
  {
    using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"));
    const updated = database
      .prepare("UPDATE workflow_dispatch_intents SET invocation_json = ? WHERE run_id = ?")
      .run(wrongJson, runId);
    assert.equal(updated.changes, 1);
  }
  const [updated] = deliveryEntryRows(fixture);
  assert.deepEqual({ ...updated }, { ...entry, invocation_json: wrongJson });
  await assertRepeatedResumeRejected(fixture, runId, /workflow entry.*different inputs/iu);
});

test("fresh CLI resume rejects a canonical Plan receipt for an Architecture-first run", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, readyTasks);
  writeFixture(fixture.specRoot, {
    "harness.json": '{"checks":["unit"],"riskPolicy":{"defaultRisk":"high"}}',
  });
  const { runId, invocationId } = await startRun(fixture, "ineligible-plan-receipt");
  const committed = await resumeRun(fixture, runId);
  assert.equal(committed.transition, "committed");
  assert.equal(committed.dispatchStatus, "succeeded");
  assert.deepEqual(deliveryEntryRows(fixture), []);

  const [completed] = runRows(fixture);
  assert.ok(typeof completed?.manifest_json === "string");
  const manifest: unknown = JSON.parse(completed.manifest_json);
  assert.ok(isRecord(manifest) && Array.isArray(manifest.scenarios));
  const attemptId = `${invocationId}:entry:plan`;
  const invocation = readStageMessage({
    version: 1,
    message: "invoke",
    runId,
    nodeId: "plan",
    attemptId,
    inputs: {
      requirements: {
        type: "requirements@1",
        digest: digestRecord({ scenarios: manifest.scenarios }),
      },
    },
  });
  {
    using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"));
    database
      .prepare(`
        INSERT INTO workflow_dispatch_intents
          (run_id, cause_invocation_id, entry_id, node_id, attempt_id, invocation_json)
        VALUES (?, ?, 'plan', 'plan', ?, ?)
      `)
      .run(runId, invocationId, attemptId, JSON.stringify(invocation));
  }
  await assertRepeatedResumeRejected(fixture, runId, /workflow entry/iu);
});
