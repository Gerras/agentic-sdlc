import assert from "node:assert/strict";
import { test } from "node:test";
import { digestBytes } from "../src/controller/runs/manifest-digest.js";
import { BindingSourceKind } from "../src/controller/workflow/definition.js";
import {
  DeliveryArtifactType,
  DeliveryEntry,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
} from "../src/controller/workflow/delivery.js";
import { prepareWorkflowDispatch } from "../src/controller/workflow/dispatch.js";
import { DispatchSelectionKind } from "../src/controller/workflow/dispatch-state.js";
import {
  addressKey,
  dispatchFixture,
  dispatchRunId,
  importedRunId,
  storedZero,
} from "./fixtures/workflow-dispatch.js";
import { completedPlanningWorkflow, savedPlannerId } from "./fixtures/workflow-planning.js";
import { repairFixture } from "./fixtures/workflow-repair.js";

test("dispatch preparation binds only the actual first-entry or predecessor plan", async () => {
  const { commit, imports, put, reader, requirements, state } = dispatchFixture();
  const flowStart = state(DeliveryNode.Plan, "plan-1", {
    kind: DispatchSelectionKind.Entry,
    entryId: DeliveryEntry.Plan,
  });
  const first = await prepareWorkflowDispatch(flowStart.active, flowStart, reader);
  assert.deepEqual({ ...first.invocation.inputs }, { requirements });
  assert.equal(first.cause, undefined);

  const storedPlan = (
    runId: string,
    attemptId: string,
    task: string,
    producer?: ReturnType<typeof completedPlanningWorkflow>,
  ) => {
    const plan = put(
      { kind: BindingSourceKind.ResultOutput, runId, attemptId, port: DeliveryPort.Plan },
      DeliveryArtifactType.Plan,
      { tasks: [task] },
    );
    commit(
      producer === undefined ? DeliveryNode.Plan : savedPlannerId,
      attemptId,
      { requirements },
      DeliveryOutcome.Planned,
      { plan },
      runId,
      undefined,
      producer,
    );
    return plan;
  };
  const inFlow = storedPlan(dispatchRunId, "plan-1", "1.1");
  const imported = storedPlan(importedRunId, "saved-plan", "1.2", completedPlanningWorkflow());
  imports.set(`${dispatchRunId}:${DeliveryEntry.Import}:${DeliveryPort.ImportedPlan}`, {
    runId: importedRunId,
    attemptId: "saved-plan",
    port: DeliveryPort.Plan,
  });
  const firstImplement = state(DeliveryNode.Implement, "implement-1", {
    kind: DispatchSelectionKind.Transition,
    predecessorId: "plan-1",
  });
  const planned = await prepareWorkflowDispatch(firstImplement.active, firstImplement, reader);
  assert.deepEqual({ ...planned.invocation.inputs }, { requirements, plan: inFlow });
  assert.deepEqual(planned.cause, {
    runId: dispatchRunId,
    nodeId: DeliveryNode.Plan,
    attemptId: "plan-1",
  });

  const importStart = state(DeliveryNode.Implement, "implement-1", {
    kind: DispatchSelectionKind.Entry,
    entryId: DeliveryEntry.Import,
  });
  const fromImport = await prepareWorkflowDispatch(importStart.active, importStart, reader);
  assert.deepEqual({ ...fromImport.invocation.inputs }, { requirements, plan: imported });
  assert.equal(fromImport.cause, undefined);
});

test("rejects active identity, absent or wrongly typed content and an incompatible imported revision", async () => {
  const {
    artifacts,
    commit,
    imports,
    put,
    reader,
    requirements,
    requirementsAddress,
    scope,
    state,
  } = dispatchFixture();
  const first = state(DeliveryNode.Plan, "plan-1", {
    kind: DispatchSelectionKind.Entry,
    entryId: DeliveryEntry.Plan,
  });
  const prepare = () => prepareWorkflowDispatch(first.active, first, reader);
  await assert.rejects(
    prepareWorkflowDispatch({ ...first.active, runId: importedRunId }, first, reader),
    /active workflow attempt/u,
  );
  await assert.rejects(
    prepareWorkflowDispatch({ ...first.active, attemptId: "plan-2" }, first, reader),
    /active workflow attempt/u,
  );
  const key = addressKey(requirementsAddress);
  const original = artifacts.get(key);
  assert.ok(original);
  artifacts.delete(key);
  await assert.rejects(prepare(), /missing required port "requirements"/u);
  artifacts.set(key, { ...original, ref: { ...requirements, type: DeliveryArtifactType.Plan } });
  await assert.rejects(prepare(), /requirements.*incompatible artifact reference/u);
  artifacts.set(key, { ...original, bytes: Buffer.from("different bytes") });
  await assert.rejects(prepare(), /sealed artifact digest/u);
  artifacts.set(key, original);

  const plan = put(
    {
      kind: BindingSourceKind.ResultOutput,
      runId: importedRunId,
      attemptId: "saved",
      port: DeliveryPort.Plan,
    },
    DeliveryArtifactType.Plan,
    { tasks: ["1.1"] },
  );
  imports.set(`${dispatchRunId}:${DeliveryEntry.Import}:${DeliveryPort.ImportedPlan}`, {
    runId: importedRunId,
    attemptId: "saved",
    port: DeliveryPort.Plan,
  });
  const importStart = state(DeliveryNode.Implement, "implement-1", {
    kind: DispatchSelectionKind.Entry,
    entryId: DeliveryEntry.Import,
  });
  for (const drift of [
    { requirementsRevision: "superseded" },
    { baseDigest: "same-revision-with-unrelated-uncommitted-work" },
  ]) {
    commit(
      savedPlannerId,
      "saved",
      { requirements },
      DeliveryOutcome.Planned,
      { plan },
      importedRunId,
      { ...scope, ...drift },
      completedPlanningWorkflow(),
    );
    await assert.rejects(
      prepareWorkflowDispatch(importStart.active, importStart, reader),
      /stale/u,
    );
  }
});

test("the exact accepted review causes repair even when another review examined identical bytes", async () => {
  const { artifacts, lookups, reader, repair, requirements, review } = repairFixture();
  const accepted = review("review-1");
  const later = review("review-2");
  assert.deepEqual(later.candidate, accepted.candidate);
  assert.deepEqual(later.findings, accepted.findings);
  const active = repair("review-1");
  const prepare = () => prepareWorkflowDispatch(active.active, active, reader);
  const result = await prepare();
  assert.deepEqual(
    { ...result.invocation.inputs },
    {
      requirements,
      plan: accepted.plan,
      candidate: accepted.candidate,
      feedback: accepted.findings,
    },
  );
  assert.deepEqual(result.cause, {
    runId: dispatchRunId,
    nodeId: DeliveryNode.Review,
    attemptId: "review-1",
  });
  assert.deepEqual(lookups, [`${dispatchRunId}:review-1`]);

  artifacts.delete(addressKey(accepted.evidenceAddress));
  await assert.rejects(prepare(), /supporting evidence.*missing its sealed artifact/u);
  assert.ok(artifacts.has(addressKey(later.evidenceAddress)));
});

test("rejects review findings or evidence citing the wrong scenario or candidate", async () => {
  const { reader, repair, review } = repairFixture();
  const active = repair("review-1");
  const prepare = () => prepareWorkflowDispatch(active.active, active, reader);
  for (const [options, message] of [
    [{ scenarioId: "missing-scenario" }, /scenario in the reviewed requirements/u],
    [{ findingCandidate: digestBytes("candidate B") }, /identify the reviewed candidate/u],
    [{ evidenceScenario: storedZero }, /does not support finding/u],
    [{ evidenceCandidate: digestBytes("candidate B") }, /does not support finding/u],
    [{ observation: " " }, /does not support finding/u],
    [{ repeatFinding: true }, /repeats finding ID "F1"/u],
  ] as const) {
    review("review-1", options);
    await assert.rejects(prepare(), message);
  }
});
