import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { isRecord } from "../../src/controller/intake/openspec.js";
import { readStageMessage } from "../../src/controller/workflow/messages.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./intake-export.js";
import { createRunFixture, deliveryEntryRows, resumeRun, runRows, startRun } from "./run-cli.js";

export type RunFixture = ReturnType<typeof createRunFixture>;

/** Reads the delivery checkpoint rows for comparing durable state across resumes. */
export function planCheckpointRows(fixture: RunFixture) {
  using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"), { readOnly: true });
  return {
    results: database
      .prepare(
        "SELECT run_id, attempt_id, result_json, artifact_digest FROM workflow_stage_results",
      )
      .all(),
    artifacts: database.prepare("SELECT digest, bytes FROM workflow_artifacts").all(),
    dispatches: deliveryEntryRows(fixture),
  };
}

export async function queuePlan(t: TestContext, key: string, firstTask = taskOne) {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, tasksDocument({ "1.1": firstTask, "1.2": taskTwo }, false));
  const started = await startRun(fixture, key);
  assert.equal(started.dispatchStatus, "pending");
  assert.deepEqual(planCheckpointRows(fixture), { results: [], artifacts: [], dispatches: [] });

  const queued = await resumeRun(fixture, started.runId);
  assert.equal(queued.transition, "committed");
  assert.equal(queued.dispatchStatus, "succeeded");
  assert.ok("deliveryEntry" in queued.output && isRecord(queued.output.deliveryEntry));
  const entry = queued.output.deliveryEntry;
  assert.equal(entry.entryId, "plan");
  const invocation = readStageMessage(entry.invocation);
  assert.equal(invocation.message, "invoke");
  assert.partialDeepStrictEqual(invocation, { runId: started.runId, nodeId: "plan" });
  assert.equal(Object.hasOwn(queued.output, "deliveryPlan"), false);
  const pending = planCheckpointRows(fixture);
  assert.deepEqual([pending.results, pending.artifacts], [[], []]);
  assert.equal(pending.dispatches.length, 1);
  return { fixture, started, entry, invocation, pending };
}

export function assertPlanCheckpoint(queued: Awaited<ReturnType<typeof queuePlan>>) {
  const { fixture, invocation, pending, started } = queued;
  const checkpoint = planCheckpointRows(fixture);
  const { results, artifacts, dispatches } = checkpoint;
  assert.equal(results.length, 1);
  assert.equal(artifacts.length, 1);
  assert.equal(dispatches.length, 2);
  assert.deepEqual(
    dispatches.filter(({ entry_id }) => entry_id === "plan"),
    pending.dispatches,
  );

  const [row] = results;
  assert.ok(row && typeof row.result_json === "string");
  const result: unknown = JSON.parse(row.result_json);
  const message = readStageMessage(result);
  assert.equal(message.message, "result");
  assert.partialDeepStrictEqual(message, {
    outcome: "planned",
    runId: invocation.runId,
    nodeId: invocation.nodeId,
    attemptId: invocation.attemptId,
  });
  assert.deepEqual(Object.keys(message.outputs), ["plan"]);
  const plan = message.outputs.plan;
  assert.ok(plan);
  assert.equal(plan.type, "plan@1");
  assert.deepEqual(
    { runId: row.run_id, attemptId: row.attempt_id, digest: row.artifact_digest },
    { runId: started.runId, attemptId: invocation.attemptId, digest: plan.digest },
  );

  const [artifact] = artifacts;
  assert.ok(artifact?.bytes instanceof Uint8Array);
  assert.equal(artifact.digest, plan.digest);
  assert.equal(`sha256:${createHash("sha256").update(artifact.bytes).digest("hex")}`, plan.digest);
  const payload: unknown = JSON.parse(Buffer.from(artifact.bytes).toString("utf8"));
  assert.ok(isRecord(payload) && Array.isArray(payload.tasks));
  assert.equal(payload.requirementsDigest, invocation.inputs.requirements?.digest);
  assert.equal(payload.tasks.length, 2);
  assert.partialDeepStrictEqual(payload.tasks[0], { id: "1.1", ...taskOne });
  assert.partialDeepStrictEqual(payload.tasks[1], { id: "1.2", ...taskTwo });

  const successorRow = dispatches.find(({ node_id }) => node_id === "implement");
  assert.ok(successorRow && typeof successorRow.invocation_json === "string");
  const successor: unknown = JSON.parse(successorRow.invocation_json);
  const next = readStageMessage(successor);
  assert.equal(next.message, "invoke");
  assert.partialDeepStrictEqual(next, { runId: started.runId, nodeId: "implement" });
  assert.notEqual(next.attemptId, invocation.attemptId);
  assert.equal(successorRow.entry_id, null);
  assert.equal(successorRow.cause_invocation_id, invocation.attemptId);
  assert.equal(successorRow.attempt_id, next.attemptId);
  assert.deepEqual(Object.keys(next.inputs).sort(), ["plan", "requirements"]);
  assert.deepEqual(next.inputs.plan, plan);
  assert.deepEqual(next.inputs.requirements, invocation.inputs.requirements);
  assert.deepEqual(
    runRows(fixture).map(({ run_id }) => run_id),
    [started.runId],
  );
  return { checkpoint, receipt: { result, successor } };
}
