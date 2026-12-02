import {
  type TerminalRoute,
  type WorkflowDefinition,
  type WorkflowNode,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
  type WorkflowTransition,
  type WorkflowTraversalLimit,
} from "./definition.js";
import {
  type StageContract,
  type StagePorts,
  stageContract,
  validatePorts,
  validateRef,
} from "./registry.js";

type ResolvedNode = {
  readonly node: WorkflowNode;
  readonly stage: StageContract;
  readonly outgoing: Map<string, WorkflowTransition>;
};

export type WorkflowIndex = ReadonlyMap<string, ResolvedNode>;

export function edgeName({ from, outcome }: WorkflowTransition): string {
  return `${from}.${outcome}`;
}

function validateTerminal(route: TerminalRoute, label: string, exhausted = false): void {
  if (route.kind !== WorkflowRouteKind.Terminal) {
    throw new Error(`${label} must end in a terminal outcome`);
  }
  if (route.status !== WorkflowTerminalStatus.Completed && Object.hasOwn(route, "exports")) {
    throw new Error(`${label} can export outputs only on completion`);
  }
  switch (route.status) {
    case WorkflowTerminalStatus.Blocked:
    case WorkflowTerminalStatus.Escalated:
      return;
    case WorkflowTerminalStatus.Delivered:
      if (exhausted) {
        throw new Error(`${label} cannot deliver after exhausting a loop`);
      }
      return;
    case WorkflowTerminalStatus.Completed:
      if (exhausted) {
        throw new Error(`${label} cannot complete after exhausting a loop`);
      }
      return;
    default:
      throw new Error(`${label} has an unknown terminal status`);
  }
}

function validateExports(route: TerminalRoute, outputs: StagePorts, label: string): void {
  if (!Object.hasOwn(route, "exports")) {
    return;
  }
  const ports = route.exports;
  if (
    !Array.isArray(ports) ||
    new Set(ports).size !== ports.length ||
    ports.some((port) => typeof port !== "string" || !Object.hasOwn(outputs, port))
  ) {
    throw new Error(`${label} must export distinct declared output ports`);
  }
}

export function validateTraversalLimit(limit: WorkflowTraversalLimit, label: string): void {
  if (!Number.isSafeInteger(limit.maxTraversals) || limit.maxTraversals <= 0) {
    throw new Error(`${label} needs a positive integer traversal limit`);
  }
  validateTerminal(limit.exhausted, `Exhausted ${label}`, true);
}

export function indexWorkflow(
  graph: WorkflowDefinition,
  stages: readonly StageContract[],
): WorkflowIndex {
  validateRef(graph, "Workflow");
  validatePorts(graph.runInputs, "Run inputs");
  const nodes = new Map<string, ResolvedNode>();
  for (const node of graph.nodes) {
    if (!node.id.trim() || nodes.has(node.id)) {
      throw new Error(`Invalid or duplicate workflow node ${JSON.stringify(node.id)}`);
    }
    const stage = stageContract(stages, node.stage);
    if (stage === undefined) {
      throw new Error(
        `Node ${node.id} references unregistered stage ${node.stage.id}@${node.stage.version}`,
      );
    }
    nodes.set(node.id, { node, stage, outgoing: new Map() });
  }

  if (graph.entries.length === 0) {
    throw new Error("Workflow requires at least one entry");
  }
  const entries = new Set<string>();
  for (const entry of graph.entries) {
    if (!entry.id.trim() || entries.has(entry.id)) {
      throw new Error(`Invalid or duplicate workflow entry ${JSON.stringify(entry.id)}`);
    }
    entries.add(entry.id);
    if (!nodes.has(entry.to)) {
      throw new Error(`Entry ${entry.id} references unknown node ${entry.to}`);
    }
    validatePorts(entry.inputs, `Entry ${entry.id} inputs`);
  }

  for (const transition of graph.transitions) {
    const { from, outcome, route } = transition;
    const label = edgeName(transition);
    if (Object.hasOwn(route, "limit")) {
      throw new Error(
        `Workflow edge ${label} cannot set a traversal limit on its route; declare a workflow loop`,
      );
    }
    const resolved = nodes.get(from);
    const outcomes = resolved?.stage.outcomes;
    const declaration =
      outcomes && Object.hasOwn(outcomes, outcome) ? outcomes[outcome] : undefined;
    if (resolved === undefined || declaration === undefined) {
      throw new Error(`Workflow edge ${label} has no registered outcome`);
    }
    if (resolved.outgoing.has(outcome)) {
      throw new Error(`Workflow edge ${label} has competing routes`);
    }
    resolved.outgoing.set(outcome, transition);
    switch (route.kind) {
      case WorkflowRouteKind.Stage:
        if (!nodes.has(route.to)) {
          throw new Error(`Workflow edge ${label} references unknown node ${route.to}`);
        }
        break;
      case WorkflowRouteKind.Terminal:
        validateTerminal(route, `Workflow edge ${label}`);
        validateExports(route, declaration.outputs, `Workflow edge ${label}`);
        break;
      default:
        throw new Error(`Workflow edge ${label} has an unknown route`);
    }
  }

  for (const { node, stage, outgoing } of nodes.values()) {
    for (const outcome of Object.keys(stage.outcomes)) {
      if (!outgoing.has(outcome)) {
        throw new Error(`Node ${node.id} has no route for registered outcome ${outcome}`);
      }
    }
  }
  return nodes;
}

export function workflowNode(index: WorkflowIndex, id: string): ResolvedNode {
  const resolved = index.get(id);
  if (resolved === undefined) {
    throw new Error(`Unknown workflow node ${id}`);
  }
  return resolved;
}

export function validateCycles(graph: WorkflowDefinition, index: WorkflowIndex): void {
  const checked = new Set<string>();
  const active = new Set<string>();
  const regions = graph.entries.map(({ to }) => to);
  function visit(id: string): void {
    if (active.has(id)) {
      throw new Error(`Unbounded workflow cycle: ${[...active, id].join(" -> ")}`);
    }
    if (checked.has(id)) {
      return;
    }
    active.add(id);
    for (const { route } of workflowNode(index, id).outgoing.values()) {
      if (route.kind === WorkflowRouteKind.Stage) {
        if (route.backEdge === undefined) {
          visit(route.to);
        } else {
          // A bounded back edge starts a separate region for the unbounded-cycle check.
          regions.push(route.to);
        }
      }
    }
    active.delete(id);
    checked.add(id);
  }
  for (const id of regions) {
    visit(id);
  }
}
