import {
  type StageRoute,
  type TerminalRoute,
  type WorkflowDefinition,
  type WorkflowLoop,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
  type WorkflowTransition,
} from "../../src/controller/workflow/definition.js";
import type { StageContract } from "../../src/controller/workflow/registry.js";

export const loopExhaustion: TerminalRoute = {
  kind: WorkflowRouteKind.Terminal,
  status: WorkflowTerminalStatus.Escalated,
};

function edge(from: string, outcome: string, to: string, backEdge?: string): WorkflowTransition {
  return {
    from,
    outcome,
    route: {
      kind: WorkflowRouteKind.Stage,
      to,
      bindings: [],
      ...(backEdge === undefined ? {} : { backEdge }),
    },
  };
}

function terminal(from: string): WorkflowTransition {
  return {
    from,
    outcome: "done",
    route: { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Completed },
  };
}

export function nestedLoopFixture() {
  const inner: WorkflowLoop = {
    id: "inner",
    header: "inner-header",
    members: ["inner-header", "inner-left", "inner-right"],
    limit: { maxTraversals: 1, exhausted: loopExhaustion },
  };
  const outer: WorkflowLoop = {
    id: "outer",
    header: "outer-header",
    members: ["outer-header", ...inner.members, "outer-footer"],
    limit: { maxTraversals: 2, exhausted: loopExhaustion },
  };
  const independent: WorkflowLoop = {
    id: "independent",
    header: "independent-header",
    members: ["independent-header"],
    limit: { maxTraversals: 1, exhausted: loopExhaustion },
  };
  const transitions = [
    edge("start", "next", "outer-header"),
    edge("outer-header", "inspect", "inner-header"),
    edge("inner-header", "left", "inner-left"),
    edge("inner-header", "right", "inner-right"),
    edge("inner-left", "retry", "inner-header", inner.id),
    edge("inner-right", "retry", "inner-header", inner.id),
    edge("inner-left", "exit", "outer-footer"),
    edge("inner-right", "exit", "outer-footer"),
    edge("outer-footer", "retry", "outer-header", outer.id),
    edge("independent-header", "retry", "independent-header", independent.id),
    terminal("outer-footer"),
    terminal("independent-header"),
  ];
  const stages: readonly StageContract[] = [...new Set(transitions.map(({ from }) => from))].map(
    (id) => ({
      id,
      version: 1,
      inputs: {},
      outcomes: Object.fromEntries(
        transitions
          .filter(({ from }) => from === id)
          .map(({ outcome }) => [outcome, { outputs: {} }]),
      ),
      capabilities: [],
    }),
  );
  const graph: WorkflowDefinition = {
    id: "loop-fixture",
    version: 1,
    runInputs: {},
    nodes: stages.map(({ id, version }) => ({ id, stage: { id, version } })),
    entries: [
      { id: "start", to: "start", inputs: {}, bindings: [] },
      { id: "outer", to: "outer-header", inputs: {}, bindings: [] },
      { id: "independent", to: "independent-header", inputs: {}, bindings: [] },
    ],
    transitions,
    loops: [inner, outer, independent],
  };
  return { graph, stages, inner, outer, independent };
}

export function changeLoopFixtureEdge(
  graph: WorkflowDefinition,
  from: string,
  outcome: string,
  edit: (route: StageRoute) => StageRoute,
): WorkflowDefinition {
  return {
    ...graph,
    transitions: graph.transitions.map((edge) =>
      edge.from === from && edge.outcome === outcome && edge.route.kind === WorkflowRouteKind.Stage
        ? { ...edge, route: edit(edge.route) }
        : edge,
    ),
  };
}
