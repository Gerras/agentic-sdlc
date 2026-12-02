import assert from "node:assert/strict";
import { test } from "node:test";
import { deliveryStages, deliveryWorkflow } from "../src/controller/workflow/delivery.js";
import {
  pinDeliveryWorkflow,
  restoreDeliveryWorkflow,
} from "../src/controller/workflow/restore.js";

test("delivery pin admission and restoration reject an unsupported version", () => {
  const graph = { ...deliveryWorkflow, version: 1 };
  const message = /unsupported delivery workflow pin version 1, expected version 2/i;
  assert.throws(() => pinDeliveryWorkflow(graph), message);
  assert.throws(() => restoreDeliveryWorkflow({ graph, stages: deliveryStages }), message);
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
      /malformed delivery workflow pin/i,
    );
  }
});
