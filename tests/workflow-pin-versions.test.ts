import assert from "node:assert/strict";
import { test } from "node:test";
import { deliveryStages, deliveryWorkflow } from "../src/controller/workflow/delivery.js";
import {
  pinDeliveryWorkflow,
  restoreDeliveryWorkflow,
} from "../src/controller/workflow/restore.js";

test("restoring a sealed v1 pin ignores reserved metadata and keeps the original route limit", () => {
  const { loops, ...graph } = deliveryWorkflow;
  const repairLimit = loops?.[0]?.limit;
  assert.ok(repairLimit);

  const legacy = {
    ...graph,
    version: 1,
    notes: "Record the original repair policy",
    transitions: graph.transitions.map((edge) => {
      if (edge.route.kind !== "stage" || edge.route.backEdge === undefined) {
        return edge;
      }
      const { backEdge, ...route } = edge.route;
      assert.equal(backEdge, "repair");
      const limit = { ...repairLimit, maxTraversals: 3 };
      return { ...edge, route: { ...route, limit, notes: "Original allowance" } };
    }),
  };
  const annotated = {
    ...legacy,
    loops: { label: "Unrelated annotation" },
    transitions: legacy.transitions.map((edge) => {
      const annotation = { backEdge: { label: "Historical metadata" } };
      const route = { ...edge.route, ...annotation };
      if (edge.route.kind === "terminal") {
        return { ...edge, route: { ...route, limit: "Annotation" } };
      }
      if (edge.route.limit === undefined) {
        return { ...edge, route };
      }
      const exhausted = { ...edge.route.limit.exhausted, ...annotation, limit: "Annotation" };
      return { ...edge, route: { ...route, limit: { ...edge.route.limit, exhausted } } };
    }),
  };
  const bytes = JSON.stringify({ graph: annotated, stages: deliveryStages });
  const stored: unknown = JSON.parse(bytes);
  assert.deepEqual(restoreDeliveryWorkflow(stored), { graph: legacy, stages: deliveryStages });
  assert.equal(JSON.stringify(stored), bytes);
  assert.throws(() => restoreDeliveryWorkflow({ graph: annotated, stages: [] }), /stage contracts/);
  assert.throws(() => pinDeliveryWorkflow(legacy), /new starts.*version 2/i);
});

test("legacy loop metadata cannot supply the required route limit", () => {
  const graph = { ...deliveryWorkflow, version: 1 };
  const stored: unknown = JSON.parse(JSON.stringify({ graph, stages: deliveryStages }));
  assert.throws(() => restoreDeliveryWorkflow(stored), /unbounded workflow cycle/i);
});

test("restoration rejects malformed and mixed v2 loop formats", () => {
  const { loops, ...graph } = deliveryWorkflow;
  const repair = loops?.[0];
  assert.ok(repair);
  const changeBackEdge = (values: object) =>
    graph.transitions.map((edge) => {
      if (edge.route.kind !== "stage" || edge.route.backEdge === undefined) {
        return edge;
      }
      return { ...edge, route: { ...edge.route, ...values } };
    });

  for (const invalid of [
    graph,
    { ...graph, loops: [{ ...repair, members: [false] }] },
    { ...graph, loops: [{ ...repair, limit: { ...repair.limit, maxTraversals: "1" } }] },
    {
      ...graph,
      loops: [
        {
          ...repair,
          limit: { ...repair.limit, exhausted: { ...repair.limit.exhausted, limit: "extra" } },
        },
      ],
    },
    { ...graph, loops, transitions: changeBackEdge({ backEdge: 1 }) },
    { ...graph, loops, transitions: changeBackEdge({ limit: repair.limit }) },
  ]) {
    assert.throws(
      () => restoreDeliveryWorkflow({ graph: invalid, stages: deliveryStages }),
      /supported delivery workflow pin/,
    );
  }
});
