import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BindingSourceKind,
  type WorkflowDefinition,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import {
  DeliveryArtifactType,
  DeliveryEntry,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
  deliveryWorkflow,
} from "../src/controller/workflow/delivery.js";
import {
  resolveDispatchBinding,
  resolveDispatchPath,
} from "../src/controller/workflow/dispatch-path.js";
import { DispatchSelectionKind } from "../src/controller/workflow/dispatch-state.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";
import {
  addressKey,
  dispatchFixture,
  dispatchRunId,
  importedRunId,
} from "./fixtures/workflow-dispatch.js";

test("rejects mismatched or inadmissible accepted predecessor envelopes", async () => {
  const { accepted, commit, put, reader, requirements, state } = dispatchFixture();
  const attemptId = "plan-1";
  const plan = put(
    {
      kind: BindingSourceKind.ResultOutput,
      runId: dispatchRunId,
      attemptId,
      port: DeliveryPort.Plan,
    },
    DeliveryArtifactType.Plan,
    { tasks: ["1.1"] },
  );
  const record = commit(DeliveryNode.Plan, attemptId, { requirements }, DeliveryOutcome.Planned, {
    plan,
  });
  const key = `${dispatchRunId}:${attemptId}`;
  const current = state(DeliveryNode.Implement, "implement-1", {
    kind: DispatchSelectionKind.Transition,
    predecessorId: attemptId,
  });
  const resolve = () => resolveDispatchPath(current, reader);
  assert.equal((await resolve()).kind, DispatchSelectionKind.Transition);

  accepted.set(key, { ...record, result: { ...record.result, attemptId: "different-plan" } });
  await assert.rejects(resolve(), /invocation and result identity/u);
  accepted.set(key, { ...record, result: { ...record.result, outcome: "unknown" } });
  await assert.rejects(resolve(), /undeclared outcome/u);
  accepted.set(key, { ...record, result: { ...record.result, outputs: {} } });
  await assert.rejects(resolve(), /missing required port "plan"/u);
  accepted.set(key, {
    ...record,
    result: { ...record.result, outputs: { ...record.result.outputs, extra: plan } },
  });
  await assert.rejects(resolve(), /port "extra" has an undeclared or incompatible artifact type/u);
  accepted.set(key, {
    ...record,
    result: { ...record.result, outcome: DeliveryOutcome.Blocked, outputs: {} },
  });
  await assert.rejects(resolve(), /does not reach "implement"/u);
});

test("requires the origin port to resolve its accepted artifact even when another has the same bytes", async () => {
  const { artifacts, commit, put, reader, requirements, state } = dispatchFixture();
  const address = {
    kind: BindingSourceKind.ResultOutput,
    runId: dispatchRunId,
    attemptId: "plan-1",
    port: DeliveryPort.Plan,
  } as const;
  const payload = { tasks: ["1.1"] };
  const plan = put(address, DeliveryArtifactType.Plan, payload);
  put({ ...address, attemptId: "plan-2" }, DeliveryArtifactType.Plan, payload);
  commit(DeliveryNode.Plan, "plan-1", { requirements }, DeliveryOutcome.Planned, { plan });
  commit(DeliveryNode.Plan, "plan-2", { requirements }, DeliveryOutcome.Planned, { plan });
  const current = state(DeliveryNode.Implement, "implement-1", {
    kind: DispatchSelectionKind.Transition,
    predecessorId: "plan-1",
  });
  const path = await resolveDispatchPath(current, reader);
  const binding = path.bindings.find(({ port }) => port === DeliveryPort.Plan);
  assert.ok(binding);
  const resolve = () =>
    resolveDispatchBinding(current, reader, path, binding, DeliveryArtifactType.Plan);
  assert.deepEqual((await resolve())?.ref, plan);
  artifacts.delete(addressKey(address));
  await assert.rejects(resolve(), /port "plan" is missing its sealed artifact/u);
});

test("an import validates its producer against the source workflow's pin", async () => {
  const { accepted, commit, imports, put, reader, requirements, scope, state } = dispatchFixture();
  const planner = "saved-planner";
  const stage = { id: planner, version: 1 };
  const producerGraph: WorkflowDefinition = {
    id: "plan-checkpoint",
    version: 1,
    runInputs: { requirements: { type: DeliveryArtifactType.Requirements } },
    nodes: [
      {
        id: planner,
        stage,
        bindings: [
          {
            port: DeliveryPort.Requirements,
            source: { kind: BindingSourceKind.RunInput, port: DeliveryPort.Requirements },
          },
        ],
      },
    ],
    entries: [{ id: "start", to: planner, inputs: {}, bindings: [] }],
    transitions: [
      {
        from: planner,
        outcome: DeliveryOutcome.Planned,
        route: { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Blocked },
      },
    ],
  };
  const producer = validateWorkflow(producerGraph, [
    {
      ...stage,
      inputs: producerGraph.runInputs,
      outcomes: {
        [DeliveryOutcome.Planned]: { outputs: { plan: { type: DeliveryArtifactType.Plan } } },
      },
      capabilities: [],
    },
  ]);
  const attemptId = "saved-1";
  const plan = put(
    {
      kind: BindingSourceKind.ResultOutput,
      runId: importedRunId,
      attemptId,
      port: DeliveryPort.Plan,
    },
    DeliveryArtifactType.Plan,
    { tasks: ["1.1"] },
  );
  const record = commit(
    planner,
    attemptId,
    { requirements },
    DeliveryOutcome.Planned,
    { plan },
    importedRunId,
    scope,
    producer,
  );
  imports.set(`${dispatchRunId}:${DeliveryEntry.Import}:${DeliveryPort.ImportedPlan}`, {
    runId: importedRunId,
    attemptId,
    port: DeliveryPort.Plan,
  });
  const current = state(DeliveryNode.Implement, "implement-1", {
    kind: DispatchSelectionKind.Entry,
    entryId: DeliveryEntry.Import,
  });
  const path = await resolveDispatchPath(current, reader);
  const binding = path.bindings.find(({ port }) => port === DeliveryPort.Plan);
  assert.ok(binding);
  const resolve = () =>
    resolveDispatchBinding(current, reader, path, binding, DeliveryArtifactType.Plan);

  assert.deepEqual((await resolve())?.ref, plan);
  accepted.set(`${importedRunId}:${attemptId}`, { ...record, workflow: current.workflow });
  await assert.rejects(resolve(), /registered workflow node stage/u);
});

test("a binding from a required run input cannot silently disappear into an optional stage port", async () => {
  const { reader, state } = dispatchFixture();
  const binding = {
    port: DeliveryPort.Feedback,
    source: { kind: BindingSourceKind.RunInput, port: "extraFeedback" },
  } as const;
  const workflow = validateWorkflow({
    ...deliveryWorkflow,
    runInputs: {
      ...deliveryWorkflow.runInputs,
      extraFeedback: { type: DeliveryArtifactType.Findings },
    },
    entries: deliveryWorkflow.entries.map((entry) =>
      entry.id === DeliveryEntry.Import
        ? { ...entry, bindings: [...entry.bindings, binding] }
        : entry,
    ),
  });
  const current = {
    ...state(DeliveryNode.Implement, "implement-1", {
      kind: DispatchSelectionKind.Entry,
      entryId: DeliveryEntry.Import,
    }),
    workflow,
  };
  const path = await resolveDispatchPath(current, reader);
  await assert.rejects(
    resolveDispatchBinding(current, reader, path, binding, DeliveryArtifactType.Findings),
    /missing required port "feedback" from run input "extraFeedback"/u,
  );
});
