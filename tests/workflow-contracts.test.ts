import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BindingSourceKind,
  type PortBinding,
  type WorkflowDefinition,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import type { StageContract } from "../src/controller/workflow/registry.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";

const plan = { type: "plan@1" };
const reviewer = {
  id: "review",
  version: 1,
  inputs: { plan },
  outcomes: { approved: { outputs: { reviewed: plan } } },
  capabilities: [],
} satisfies StageContract;
const source = {
  port: "plan",
  source: { kind: BindingSourceKind.RunInput, port: "current" },
} as const;

/** Supplies the smallest reusable stage graph that consumes a Plan and can export its reviewed result. */
function reviewGraph(bindings: readonly PortBinding[] = [source]): WorkflowDefinition {
  return {
    id: "review-plan",
    version: 1,
    runInputs: { current: plan, other: plan, wrong: { type: "finding@1" } },
    nodes: [{ id: "inspect", stage: { id: "review", version: 1 } }],
    entries: [{ id: "start", to: "inspect", inputs: {}, bindings }],
    transitions: [
      {
        from: "inspect",
        outcome: "approved",
        route: {
          kind: WorkflowRouteKind.Terminal,
          status: WorkflowTerminalStatus.Completed,
          exports: ["reviewed"],
        },
      },
    ],
  };
}

test("a reusable Plan input requires exactly one present, compatible source", () => {
  for (const [ports, diagnostic] of [
    [[], /missing its required source/u],
    [["missing"], /unavailable source/u],
    [["wrong"], /requires plan@1/u],
    [["current", "other"], /competing sources/u],
  ] as const) {
    const graph = reviewGraph(
      ports.map((port) => ({ ...source, source: { ...source.source, port } })),
    );
    assert.throws(() => validateWorkflow(graph, [reviewer]), diagnostic);
  }
});

test("a workflow captures the exact referenced stage and rejects invalid export or contract versions", () => {
  const graph = reviewGraph();
  const pinned = validateWorkflow(graph, [reviewer, { ...reviewer, id: "unused" }]);
  assert.deepEqual(pinned.stages, [reviewer]);
  assert.notEqual(pinned.graph, graph);
  assert.ok(Object.isFrozen(pinned.graph.nodes));
  assert.throws(
    () => validateWorkflow(graph, [{ ...reviewer, version: 2 }]),
    /unregistered stage/u,
  );
  assert.throws(() => validateWorkflow(graph, [reviewer, reviewer]), /duplicate registry/u);
  assert.throws(
    () => validateWorkflow(graph, [{ ...reviewer, inputs: { plan: { type: "plan" } } }]),
    /artifact type/u,
  );
  assert.throws(
    () => validateWorkflow(graph, [{ ...reviewer, outcomes: { approved: { outputs: {} } } }]),
    /export/iu,
  );
});
