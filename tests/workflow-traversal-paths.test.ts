import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BindingSourceKind,
  type PortBinding,
  type StageRoute,
  type WorkflowDefinition,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import type { StageContract } from "../src/controller/workflow/registry.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";

const value = { type: "value@1" };
const optional = { ...value, required: false } as const;
const carry = { first: optional, second: optional };
const terminal = { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Blocked };
const limit = { maxTraversals: 1, exhausted: terminal };

function stage(
  id: string,
  inputs: StageContract["inputs"],
  outcomes: readonly string[],
): StageContract {
  return {
    id,
    version: 1,
    inputs,
    outcomes: Object.fromEntries(outcomes.map((outcome) => [outcome, { outputs: {} }])),
    capabilities: [],
  };
}

const stages = [
  stage("outer", carry, ["enter"]),
  stage("inner", carry, ["retry", "revise", "leave"]),
  stage("decide", carry, ["repeat", "finish"]),
  stage("consume", { first: value }, ["done"]),
];

function bind(port: string, source: string, kind: BindingSourceKind): PortBinding {
  return { port, source: { kind, port: source } };
}

const forward = [
  bind("first", "first", BindingSourceKind.InvocationInput),
  bind("second", "second", BindingSourceKind.InvocationInput),
];
// It takes two inner traversals for the optional run input to reach the required consumer.
const shift = [
  bind("first", "second", BindingSourceKind.InvocationInput),
  bind("second", "maybe", BindingSourceKind.RunInput),
];

function to(to: string, bindings: readonly PortBinding[], backEdge?: string): StageRoute {
  return {
    kind: WorkflowRouteKind.Stage,
    to,
    bindings,
    ...(backEdge === undefined ? {} : { backEdge }),
  };
}

function graph(repeatOuter: boolean): WorkflowDefinition {
  const inner = { id: "inner-pass", header: "inner", members: ["inner"], limit };
  const outer = { id: "outer-pass", header: "outer", members: ["outer", "inner", "decide"], limit };
  const initial = ["first", "second"].map((port) =>
    bind(port, "present", BindingSourceKind.RunInput),
  );
  return {
    id: "nested-validation",
    version: 1,
    runInputs: { present: value, maybe: optional },
    entries: [{ id: "start", to: "outer", inputs: {}, bindings: initial }],
    nodes: stages.map(({ id, version }) => ({ id, stage: { id, version } })),
    loops: repeatOuter ? [outer, inner] : [inner],
    transitions: [
      { from: "outer", outcome: "enter", route: to("inner", forward) },
      { from: "inner", outcome: "retry", route: to("inner", shift, inner.id) },
      { from: "inner", outcome: "revise", route: to("inner", shift, inner.id) },
      { from: "inner", outcome: "leave", route: to("decide", forward) },
      {
        from: "decide",
        outcome: "repeat",
        route: repeatOuter ? to("outer", forward, outer.id) : terminal,
      },
      {
        from: "decide",
        outcome: "finish",
        route: to("consume", [bind("first", "first", BindingSourceKind.InvocationInput)]),
      },
      { from: "consume", outcome: "done", route: terminal },
    ],
  };
}

test("two back edges share one allowance when validating reachable input bindings", () => {
  assert.doesNotThrow(() => validateWorkflow(graph(false), stages));
});

test("a new inner activation makes another traversal reachable on the next outer pass", () => {
  assert.throws(
    () => validateWorkflow(graph(true), stages),
    /inner\.retry.*decide\.repeat.*inner\.retry.*node consume input first has optional source/u,
  );
});
