import assert from "node:assert/strict";
import { test } from "node:test";
import { validateWorkflow } from "../src/controller/workflow/validate.js";
import { changeLoopFixtureEdge, nestedLoopFixture } from "./fixtures/workflow-loops.js";

test("structured intake accepts nested, disjoint and branching loops in any declaration order", () => {
  const { graph, stages, inner, outer, independent } = nestedLoopFixture();
  assert.deepEqual(validateWorkflow(graph, stages).graph, graph);
  assert.doesNotThrow(() =>
    validateWorkflow({ ...graph, loops: [outer, independent, inner] }, stages),
  );
});

test("an inner edge cannot skip its own header or jump straight to an enclosing header", () => {
  const { graph, stages, outer, inner } = nestedLoopFixture();
  const cases = [
    [
      outer.header,
      inner.id,
      /edge inner-left.retry -> outer-header must return to header inner-header/u,
    ],
    [
      outer.header,
      outer.id,
      /edge inner-left.retry.*innermost owner requires header inner-header/u,
    ],
    [
      outer.header,
      undefined,
      /edge inner-left.retry.*enclosing header outer-header; expected header inner-header/u,
    ],
    [
      "inner-right",
      inner.id,
      /edge inner-left.retry -> inner-right must return to header inner-header/u,
    ],
  ] as const;
  for (const [to, backEdge, message] of cases) {
    const invalid = changeLoopFixtureEdge(
      graph,
      "inner-left",
      "retry",
      ({ backEdge: _old, ...route }) => ({
        ...route,
        to,
        ...(backEdge === undefined ? {} : { backEdge }),
      }),
    );
    assert.throws(() => validateWorkflow(invalid, stages), message);
  }
});

test("entries from a workflow or enclosing body must reach a loop through its header", () => {
  const { graph, stages } = nestedLoopFixture();
  const extraEntry = {
    ...graph,
    entries: [...graph.entries, { id: "side", to: "inner-left", inputs: {}, bindings: [] }],
  };
  assert.throws(
    () => validateWorkflow(extraEntry, stages),
    /Loop inner: entry side -> inner-left must enter at header inner-header/u,
  );
  const wrongEntry = changeLoopFixtureEdge(graph, "outer-header", "inspect", (route) => ({
    ...route,
    to: "inner-right",
  }));
  assert.throws(
    () => validateWorkflow(wrongEntry, stages),
    /Loop inner: edge outer-header.inspect -> inner-right must enter at header inner-header/u,
  );
  const skipsOuter = changeLoopFixtureEdge(graph, "start", "next", (route) => ({
    ...route,
    to: "inner-header",
  }));
  assert.throws(
    () => validateWorkflow(skipsOuter, stages),
    /Loop outer: edge start.next -> inner-header must enter at header outer-header/u,
  );
});

test("every internal edge to a header must name its owner, and external entry cannot charge it", () => {
  const { graph, stages, outer } = nestedLoopFixture();
  const uncharged = changeLoopFixtureEdge(
    graph,
    "inner-left",
    "retry",
    ({ backEdge: _omit, ...route }) => route,
  );
  assert.throws(
    () => validateWorkflow(uncharged, stages),
    /Loop inner: edge inner-left.retry -> inner-header must declare a back edge to header inner-header/u,
  );
  const externalCharge = changeLoopFixtureEdge(graph, "start", "next", (route) => ({
    ...route,
    backEdge: outer.id,
  }));
  assert.throws(
    () => validateWorkflow(externalCharge, stages),
    /Loop outer: edge start.next.*must start inside the loop and return to header outer-header/u,
  );
  for (const backEdge of ["", "unregistered"]) {
    const unknown = changeLoopFixtureEdge(graph, "inner-left", "retry", (route) => ({
      ...route,
      backEdge,
    }));
    assert.throws(
      () => validateWorkflow(unknown, stages),
      /edge inner-left.retry.*names unknown loop/u,
    );
  }
});
