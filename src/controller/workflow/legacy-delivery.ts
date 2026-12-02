import {
  type StageRoute,
  type TerminalRoute,
  type WorkflowDefinition,
  WorkflowRouteKind,
  type WorkflowTransition,
} from "./definition.js";
import { deliveryLegacyWorkflowVersion, deliveryWorkflowId } from "./delivery.js";

type LegacyStageRoute = Omit<StageRoute, "backEdge"> & { readonly backEdge?: unknown };
type LegacyTransition = Omit<WorkflowTransition, "route"> & {
  readonly route: LegacyStageRoute | TerminalRoute;
};

export type LegacyDeliveryGraph = Omit<WorkflowDefinition, "loops" | "transitions"> & {
  readonly id: typeof deliveryWorkflowId;
  readonly version: typeof deliveryLegacyWorkflowVersion;
  readonly loops?: unknown;
  readonly transitions: readonly LegacyTransition[];
};

function isLegacyDeliveryGraph(
  graph: WorkflowDefinition | LegacyDeliveryGraph,
): graph is LegacyDeliveryGraph {
  return graph.id === deliveryWorkflowId && graph.version === deliveryLegacyWorkflowVersion;
}

function terminal(
  route: TerminalRoute & { readonly backEdge?: unknown; readonly limit?: unknown },
): TerminalRoute {
  const { backEdge: _backEdge, limit: _limit, ...legacy } = route;
  return legacy;
}

function dispatchRoute(route: LegacyTransition["route"]): WorkflowTransition["route"] {
  if (route.kind === WorkflowRouteKind.Terminal) {
    return terminal(route);
  }
  const { backEdge: _backEdge, ...legacy } = route;
  if (legacy.limit === undefined) {
    return legacy;
  }
  return {
    ...legacy,
    limit: { ...legacy.limit, exhausted: terminal(legacy.limit.exhausted) },
  };
}

/** Project metadata newly reserved by structured loops out of the delivery v1 dispatch graph. */
export function workflowDispatchGraph(
  graph: WorkflowDefinition | LegacyDeliveryGraph,
): WorkflowDefinition {
  if (!isLegacyDeliveryGraph(graph)) {
    return graph;
  }
  const { loops: _loops, ...legacy } = graph;
  return {
    ...legacy,
    transitions: legacy.transitions.map((edge) => ({ ...edge, route: dispatchRoute(edge.route) })),
  };
}
