import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";
import {
  changeLoopFixtureEdge,
  loopExhaustion,
  nestedLoopFixture,
} from "./fixtures/workflow-loops.js";

test("loop declarations require unique IDs and headers, strict nesting, and known members", () => {
  const { graph, stages, outer, inner, independent } = nestedLoopFixture();
  const cases = [
    [{ ...inner, id: " " }, /invalid .* workflow loop/iu],
    [{ ...inner, id: outer.id }, /duplicate workflow loop "outer"/u],
    [
      { ...inner, header: outer.header, members: [...inner.members, outer.header] },
      /share header outer-header/u,
    ],
    [{ ...inner, members: outer.members }, /must be disjoint or strictly nested/u],
    [
      { ...inner, members: [...inner.members, independent.header] },
      /must be disjoint or strictly nested/u,
    ],
    [{ ...inner, members: ["inner-right"] }, /must include its header inner-header/u],
    [{ ...inner, members: [...inner.members, inner.header] }, /duplicate members/u],
    [{ ...inner, members: [...inner.members, "absent"] }, /references unknown member absent/u],
  ] as const;
  for (const [mutated, message] of cases) {
    assert.throws(
      () => validateWorkflow({ ...graph, loops: [outer, independent, mutated] }, stages),
      message,
    );
  }
});

test("structured and legacy limit formats cannot be mixed", () => {
  const { graph, stages, inner } = nestedLoopFixture();
  const { loops: _omit, ...legacy } = graph;
  assert.throws(
    () => validateWorkflow(legacy, stages),
    /edge inner-left.retry.*back edge without structured loop declarations/u,
  );
  for (const loops of [graph.loops, []] as const) {
    const legacyLimit = changeLoopFixtureEdge(graph, "start", "next", (route) => ({
      ...route,
      limit: inner.limit,
    }));
    assert.throws(
      () => validateWorkflow({ ...legacyLimit, loops: loops ?? [] }, stages),
      /edge start.next.*legacy traversal limit with structured loops/u,
    );
  }
});

test("loop limits require positive bounds and exhaustion must stop or escalate", () => {
  const { graph, stages, inner, outer, independent } = nestedLoopFixture();
  for (const [limit, message] of [
    [{ maxTraversals: 0, exhausted: loopExhaustion }, /Loop inner.*positive integer/u],
    [
      {
        maxTraversals: 1,
        exhausted: { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Completed },
      },
      /Loop inner.*cannot complete after exhausting a loop/u,
    ],
  ] as const) {
    assert.throws(
      () =>
        validateWorkflow({ ...graph, loops: [outer, independent, { ...inner, limit }] }, stages),
      message,
    );
  }
});

test("declared loops have a back edge and can reach every member through their header", () => {
  const { graph, stages, inner, outer, independent } = nestedLoopFixture();
  const unused = changeLoopFixtureEdge(
    graph,
    independent.header,
    "retry",
    ({ backEdge: _omit, ...route }) => ({ ...route, to: "start" }),
  );
  assert.throws(
    () => validateWorkflow(unused, stages),
    /Loop independent needs a back edge to header independent-header/u,
  );

  const detached = { id: "detached", version: 1 };
  const graphWithDetachedMember = {
    ...graph,
    nodes: [...graph.nodes, { id: detached.id, stage: detached }],
    transitions: [
      ...graph.transitions,
      {
        from: detached.id,
        outcome: "done",
        route: loopExhaustion,
      },
    ],
    loops: [inner, outer, { ...independent, members: [...independent.members, detached.id] }],
  };
  assert.throws(
    () =>
      validateWorkflow(graphWithDetachedMember, [
        ...stages,
        { ...detached, inputs: {}, outcomes: { done: { outputs: {} } }, capabilities: [] },
      ]),
    /Loop independent cannot reach member detached from header independent-header/u,
  );
});
