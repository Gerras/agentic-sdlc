import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BindingSourceKind,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import {
  DeliveryArtifactType,
  DeliveryEntry,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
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
import {
  completedPlanningWorkflow,
  savedPlannerId,
  unexportedPlanPort,
} from "./fixtures/workflow-planning.js";

function planImportFixture() {
  const { accepted, artifacts, commit, imports, put, reader, requirements, scope, state } =
    dispatchFixture();
  const workflow = completedPlanningWorkflow();
  const attemptId = "saved-1";
  const address = {
    kind: BindingSourceKind.ResultOutput,
    runId: importedRunId,
    attemptId,
    port: DeliveryPort.Plan,
  } as const;
  const payload = { tasks: ["1.1"] };
  const plan = put(address, DeliveryArtifactType.Plan, payload);
  const alternatePlan = put(
    { ...address, port: unexportedPlanPort },
    DeliveryArtifactType.Plan,
    payload,
  );
  const record = commit(
    savedPlannerId,
    attemptId,
    { requirements },
    DeliveryOutcome.Planned,
    { plan, [unexportedPlanPort]: alternatePlan },
    importedRunId,
    scope,
    workflow,
  );
  const attemptKey = `${importedRunId}:${attemptId}`;
  const importKey = `${dispatchRunId}:${DeliveryEntry.Import}:${DeliveryPort.ImportedPlan}`;
  const selection = { runId: importedRunId, attemptId, port: DeliveryPort.Plan };
  imports.set(importKey, selection);
  const current = state(DeliveryNode.Implement, "implement-1", {
    kind: DispatchSelectionKind.Entry,
    entryId: DeliveryEntry.Import,
  });
  async function resolve() {
    const path = await resolveDispatchPath(current, reader);
    const binding = path.bindings.find(({ port }) => port === DeliveryPort.Plan);
    assert.ok(binding);
    return resolveDispatchBinding(current, reader, path, binding, DeliveryArtifactType.Plan);
  }
  return {
    accepted,
    address,
    alternatePlan,
    artifacts,
    attemptKey,
    current,
    importKey,
    imports,
    plan,
    record,
    resolve,
    selection,
  };
}

test("a completed planning run can export the selected port through its own pinned workflow", async () => {
  const { accepted, attemptKey, current, plan, record, resolve } = planImportFixture();
  assert.deepEqual((await resolve())?.ref, plan);
  accepted.set(attemptKey, { ...record, workflow: current.workflow });
  await assert.rejects(resolve(), /registered workflow node stage/u);
});

test("an unsuccessful producer can retain a draft plan without exporting it", async () => {
  const { accepted, address, artifacts, attemptKey, plan, record, resolve } = planImportFixture();
  for (const outcome of [DeliveryOutcome.Blocked, DeliveryOutcome.Inconclusive]) {
    accepted.set(attemptKey, {
      ...record,
      result: { ...record.result, outcome, outputs: { [DeliveryPort.Plan]: plan } },
    });
    await assert.rejects(resolve(), /no authorized export "plan" on saved-planner\./u);
    assert.deepEqual(artifacts.get(addressKey(address))?.ref, plan);
  }
});

test("an import requires the exact exported port, accepted attempt, scope and artifact", async () => {
  const {
    accepted,
    address,
    alternatePlan,
    artifacts,
    attemptKey,
    importKey,
    imports,
    plan,
    record,
    resolve,
    selection,
  } = planImportFixture();
  assert.deepEqual(alternatePlan, plan);
  imports.set(importKey, { ...selection, port: unexportedPlanPort });
  await assert.rejects(
    resolve(),
    /no authorized export "alternatePlan" on saved-planner\.planned/u,
  );
  imports.set(importKey, selection);

  for (const identity of [{ runId: dispatchRunId }, { attemptId: "other-attempt" }]) {
    accepted.set(attemptKey, {
      ...record,
      invocation: { ...record.invocation, ...identity },
      result: { ...record.result, ...identity },
    });
    await assert.rejects(resolve(), /invocation and result identity/u);
  }
  accepted.set(attemptKey, { ...record, scope: { ...record.scope, change: "another-change" } });
  await assert.rejects(resolve(), /stale or belongs to another change or base/u);
  accepted.set(attemptKey, record);
  artifacts.delete(addressKey(address));
  await assert.rejects(resolve(), /missing its sealed artifact/u);
});

test("workflow validation rejects export declarations on unsuccessful routes and undeclared ports", () => {
  const { graph, stages } = completedPlanningWorkflow();
  for (const [target, ports, message] of [
    [DeliveryOutcome.Blocked, [DeliveryPort.Plan], /can export outputs only on completion/u],
    [DeliveryOutcome.Planned, ["missing"], /must export distinct declared output ports/u],
    [
      DeliveryOutcome.Planned,
      [DeliveryPort.Plan, DeliveryPort.Plan],
      /must export distinct declared output ports/u,
    ],
  ] as const) {
    const transitions = graph.transitions.map((edge) =>
      edge.outcome === target
        ? {
            ...edge,
            route: Object.defineProperty(structuredClone(edge.route), "exports", {
              enumerable: true,
              value: ports,
            }),
          }
        : edge,
    );
    assert.throws(() => validateWorkflow({ ...graph, transitions }, stages), message);
  }
});

test("a completed result with no export declaration cannot authorize reuse", async () => {
  const { accepted, attemptKey, record, resolve } = planImportFixture();
  const { graph, stages } = record.workflow;
  const transitions = graph.transitions.map((edge) =>
    edge.outcome === DeliveryOutcome.Planned
      ? {
          ...edge,
          route: { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Completed },
        }
      : edge,
  );
  accepted.set(attemptKey, {
    ...record,
    workflow: validateWorkflow({ ...graph, transitions }, stages),
  });
  await assert.rejects(resolve(), /no authorized export "plan" on saved-planner\.planned/u);
});
