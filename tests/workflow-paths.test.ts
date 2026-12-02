import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BindingSourceKind,
  type StageRoute,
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
  deliveryRepairContract,
  deliveryStages,
  deliveryWorkflow,
} from "../src/controller/workflow/delivery.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";

function withRepairRoute(edit: (route: StageRoute) => StageRoute): WorkflowDefinition {
  return {
    ...deliveryWorkflow,
    transitions: deliveryWorkflow.transitions.map((edge) => {
      if (
        edge.from === deliveryRepairContract.from &&
        edge.outcome === deliveryRepairContract.outcome &&
        edge.route.kind === WorkflowRouteKind.Stage
      ) {
        return { ...edge, route: edit(edge.route) };
      }
      return edge;
    }),
  };
}

test("first entry permits absent feedback and requires one plan on each alternative", () => {
  assert.doesNotThrow(() => validateWorkflow(deliveryWorkflow));
  const stages = deliveryStages.map((stage) =>
    stage.id === DeliveryNode.Implement
      ? {
          ...stage,
          inputs: {
            ...stage.inputs,
            [DeliveryPort.Feedback]: { type: DeliveryArtifactType.Findings },
          },
        }
      : stage,
  );
  assert.throws(
    () => validateWorkflow(deliveryWorkflow, stages),
    /entry plan -> plan.*implement: node implement input feedback.*required source/i,
  );
  const noImportSource = {
    ...deliveryWorkflow,
    entries: deliveryWorkflow.entries.map((entry) =>
      entry.id === DeliveryEntry.Import ? { ...entry, bindings: [] } : entry,
    ),
  };
  assert.throws(
    () => validateWorkflow(noImportSource),
    /entry import -> implement: node implement input plan.*required source/i,
  );
  const optionalPlan = {
    ...deliveryWorkflow,
    entries: deliveryWorkflow.entries.map((entry) =>
      entry.id === DeliveryEntry.Import
        ? {
            ...entry,
            inputs: {
              [DeliveryPort.ImportedPlan]: {
                type: DeliveryArtifactType.Plan,
                required: false as const,
              },
            },
          }
        : entry,
    ),
  };
  assert.throws(
    () => validateWorkflow(optionalPlan),
    /entry import -> implement: node implement input plan has optional source entry_input.importedPlan/i,
  );
});

test("repair requires the same review's findings and reviewed candidate independently", () => {
  const cases = [
    [deliveryRepairContract.findingsBinding, DeliveryArtifactType.Findings],
    [deliveryRepairContract.candidateBinding, DeliveryArtifactType.Candidate],
  ] as const;
  for (const [required, type] of cases) {
    const missing = withRepairRoute((route) => ({
      ...route,
      bindings: route.bindings.filter(({ port }) => port !== required.port),
    }));
    const ambient = { ...missing.runInputs, substitute: { type } };
    const expected = `Edge review.changes_requested -> implement: input ${required.port} requires binding from ${required.source.kind}.${required.source.port}`;
    assert.throws(() => validateWorkflow({ ...missing, runInputs: ambient }), {
      message: expected,
    });
    const replaced = withRepairRoute((route) => ({
      ...route,
      bindings: route.bindings.map((binding) =>
        binding.port === required.port
          ? { ...binding, source: { kind: BindingSourceKind.RunInput, port: "substitute" } }
          : binding,
      ),
    }));
    assert.throws(() => validateWorkflow({ ...replaced, runInputs: ambient }), {
      message: expected,
    });
  }
});

test("a competing candidate identifies both compatible sources on the repair path", () => {
  const { candidateBinding } = deliveryRepairContract;
  const graph = {
    ...deliveryWorkflow,
    runInputs: {
      ...deliveryWorkflow.runInputs,
      candidate: { type: DeliveryArtifactType.Candidate },
    },
    nodes: deliveryWorkflow.nodes.map((node) =>
      node.id === DeliveryNode.Implement
        ? {
            ...node,
            bindings: [
              ...(node.bindings ?? []),
              {
                port: candidateBinding.port,
                source: { kind: BindingSourceKind.RunInput, port: candidateBinding.port },
              },
            ],
          }
        : node,
    ),
  };
  assert.throws(
    () => validateWorkflow(graph),
    /review.changes_requested -> implement: node implement input candidate has competing sources run_input.candidate and invocation_input.candidate/i,
  );
});

test("a findings output cannot supply a candidate input", () => {
  const { candidateBinding, findingsBinding } = deliveryRepairContract;
  const graph = withRepairRoute((route) => ({
    ...route,
    bindings: route.bindings.map((binding) =>
      binding.port === candidateBinding.port
        ? { ...binding, source: findingsBinding.source }
        : binding,
    ),
  }));
  assert.throws(
    () => validateWorkflow(graph),
    /review.changes_requested -> implement: node implement input candidate requires candidate@1.*result_output.findings declares review-findings@1/,
  );
});

test("repair must be bounded and only the registered acceptance path can deliver", () => {
  const unbounded = withRepairRoute(({ backEdge: _owner, ...route }) => route);
  assert.throws(() => validateWorkflow(unbounded), /review\.changes_requested/i);
  const exhaustedDelivery = {
    ...deliveryWorkflow,
    loops:
      deliveryWorkflow.loops?.map((loop) => ({
        ...loop,
        limit: {
          ...loop.limit,
          exhausted: { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Delivered },
        },
      })) ?? [],
  };
  assert.throws(
    () => validateWorkflow(exhaustedDelivery),
    /exhausted loop repair.*cannot deliver/i,
  );
  const bypass: WorkflowDefinition = {
    ...deliveryWorkflow,
    transitions: deliveryWorkflow.transitions.map((edge) =>
      edge.from === DeliveryNode.Review && edge.outcome === DeliveryOutcome.Approved
        ? {
            ...edge,
            route: { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Delivered },
          }
        : edge,
    ),
  };
  assert.throws(
    () => validateWorkflow(bypass),
    /review.approved can deliver only through registered acceptance/i,
  );
});
