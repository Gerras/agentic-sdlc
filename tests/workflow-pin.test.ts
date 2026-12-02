import assert from "node:assert/strict";
import { test } from "node:test";
import { BindingSourceKind } from "../src/controller/workflow/definition.js";
import {
  DeliveryArtifactType,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
  deliveryStages,
  deliveryWorkflow,
} from "../src/controller/workflow/delivery.js";
import type { StageContract } from "../src/controller/workflow/registry.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";

test("intake pins a detached, immutable graph and only the contracts it references", () => {
  const staged = deliveryStages.map((stage) => ({
    ...stage,
    capabilities: [...stage.capabilities],
  }));
  const first = staged[0];
  assert.ok(first);
  const unused: StageContract = { ...first, id: "unused" };
  const runInputs = { ...deliveryWorkflow.runInputs };
  const graph = { ...deliveryWorkflow, runInputs };
  const pinned = validateWorkflow(graph, [...staged, unused]);
  assert.deepEqual(pinned.graph, graph);
  assert.deepEqual(pinned.stages, staged);
  const entry = pinned.graph.entries.find(({ id }) => id === "import");
  assert.ok(entry);
  assert.ok(Object.isFrozen(entry.bindings[0]?.source));
  assert.ok(Object.isFrozen(pinned.stages[0]?.capabilities));
  first.capabilities.push("unapproved");
  delete runInputs.requirements;
  assert.ok(Object.hasOwn(pinned.graph.runInputs, DeliveryPort.Requirements));
  assert.ok(!pinned.stages[0]?.capabilities.includes("unapproved"));
});

test("intake rejects unregistered graph and stage versions", () => {
  const unsupported = {
    ...deliveryWorkflow,
    nodes: deliveryWorkflow.nodes.map((node) =>
      node.id === DeliveryNode.Review ? { ...node, stage: { ...node.stage, version: 2 } } : node,
    ),
  };
  assert.throws(() => validateWorkflow(unsupported), /node review.*unregistered stage review@2/i);
  for (const version of [1, 3]) {
    assert.throws(() => validateWorkflow({ ...deliveryWorkflow, version }), {
      message: `Unregistered delivery workflow version ${version}`,
    });
  }
});

test("delivery requires the named repair loop even if the graph could route with another loop", () => {
  const replacement = "alternate";
  const graph = {
    ...deliveryWorkflow,
    loops: deliveryWorkflow.loops?.map((loop) => ({ ...loop, id: replacement })) ?? [],
    transitions: deliveryWorkflow.transitions.map((edge) => {
      if (edge.route.kind !== "stage" || edge.route.backEdge === undefined) {
        return edge;
      }
      return { ...edge, route: { ...edge.route, backEdge: replacement } };
    }),
  };
  assert.throws(() => validateWorkflow(graph), /review.changes_requested.*owned by loop repair/i);
});

test("intake rejects unversioned artifacts and missing declared outcome routes", () => {
  const input = {
    ...deliveryWorkflow,
    runInputs: { [DeliveryPort.Requirements]: { type: "requirements" } },
  };
  assert.throws(() => validateWorkflow(input), /run inputs.*artifact type requirements/i);
  const missingBlock = {
    ...deliveryWorkflow,
    transitions: deliveryWorkflow.transitions.filter(
      ({ from, outcome }) => from !== DeliveryNode.Review || outcome !== DeliveryOutcome.Blocked,
    ),
  };
  assert.throws(() => validateWorkflow(missingBlock), /node review has no route.*blocked/i);
});

test("every delivery stage must consume the requirements pinned for the run", () => {
  for (const target of Object.values(DeliveryNode)) {
    const graph = {
      ...deliveryWorkflow,
      runInputs: {
        ...deliveryWorkflow.runInputs,
        alternate: { type: DeliveryArtifactType.Requirements },
      },
      nodes: deliveryWorkflow.nodes.map((node) =>
        node.id === target
          ? {
              ...node,
              bindings: (node.bindings ?? []).map((binding) =>
                binding.port === DeliveryPort.Requirements
                  ? { ...binding, source: { kind: BindingSourceKind.RunInput, port: "alternate" } }
                  : binding,
              ),
            }
          : node,
      ),
    };
    assert.throws(() => validateWorkflow(graph), {
      message: `Node ${target}: input requirements requires binding from run_input.requirements`,
    });
  }
});

test("delivery cannot pin a same-version acceptance contract missing its evidence output", () => {
  const stages = deliveryStages.map((stage) =>
    stage.id === DeliveryNode.Accept
      ? {
          ...stage,
          outcomes: { ...stage.outcomes, [DeliveryOutcome.Accepted]: { outputs: {} } },
        }
      : stage,
  );
  assert.throws(
    () => validateWorkflow(deliveryWorkflow, stages),
    /delivery node accept requires the built-in accept@1 contract/i,
  );
});
