import {
  BindingSourceKind,
  type PortBinding,
  type StageRoute,
  type WorkflowDefinition,
  type WorkflowLoop,
  WorkflowRouteKind,
  type WorkflowTransition,
} from "./definition.js";
import type { StagePort, StagePorts } from "./registry.js";
import { edgeName, type WorkflowIndex, workflowNode } from "./workflow-index.js";

type SourcePorts = Readonly<Partial<Record<BindingSourceKind, StagePorts>>>;
type Ingress = {
  readonly to: string;
  readonly bindings: readonly PortBinding[];
};
type Traversals = ReadonlyMap<WorkflowTransition | string, number>;

export function bindingSourceName({ source }: PortBinding): string {
  return `${source.kind}.${source.port}`;
}

function bindInputs(
  index: WorkflowIndex,
  ingress: Ingress,
  sources: SourcePorts,
  path: string,
): StagePorts {
  const { node, stage } = workflowNode(index, ingress.to);
  const bound = new Map<string, { readonly source: string; readonly artifact: StagePort }>();
  for (const binding of [...(node.bindings ?? []), ...ingress.bindings]) {
    const { port, source } = binding;
    const input = `${path}: node ${node.id} input ${port}`;
    const target = Object.hasOwn(stage.inputs, port) ? stage.inputs[port] : undefined;
    if (target === undefined) {
      throw new Error(`${input} is not declared`);
    }
    const name = bindingSourceName(binding);
    const existing = bound.get(port);
    if (existing !== undefined) {
      throw new Error(`${input} has competing sources ${existing.source} and ${name}`);
    }
    const scope = sources[source.kind];
    const artifact = scope && Object.hasOwn(scope, source.port) ? scope[source.port] : undefined;
    if (artifact === undefined) {
      throw new Error(`${input} has unavailable source ${name}`);
    }
    if (target.type !== artifact.type) {
      throw new Error(
        `${input} requires ${target.type} but source ${name} declares ${artifact.type}`,
      );
    }
    bound.set(port, { source: name, artifact });
  }

  for (const [port, target] of Object.entries(stage.inputs)) {
    const binding = bound.get(port);
    if (
      target.required !== false &&
      (binding === undefined || binding.artifact.required === false)
    ) {
      const reason =
        binding === undefined
          ? "is missing its required source"
          : `has optional source ${binding.source}`;
      throw new Error(`${path}: node ${node.id} input ${port} ${reason}`);
    }
  }
  return Object.fromEntries([...bound].map(([port, { artifact }]) => [port, artifact]));
}

function noMoreTraversals(previous: Traversals, current: Traversals): boolean {
  return [...previous].every(([owner, count]) => count <= (current.get(owner) ?? 0));
}

function advanceTraversalCounts(
  edge: WorkflowTransition,
  route: StageRoute,
  loops: ReadonlyMap<string, WorkflowLoop>,
  traversals: Traversals,
): Traversals | undefined {
  const loop = route.backEdge === undefined ? undefined : loops.get(route.backEdge);
  const limit = loop?.limit ?? route.limit;
  const owner = loop?.id ?? edge;
  const used = traversals.get(owner) ?? 0;
  if (limit !== undefined && used >= limit.maxTraversals) {
    return undefined;
  }

  // A later entry gets a fresh allowance. Legacy pins keep their per-edge counts.
  const next = new Map(traversals);
  for (const active of next.keys()) {
    if (typeof active === "string" && !loops.get(active)?.members.includes(route.to)) {
      next.delete(active);
    }
  }
  if (limit !== undefined) {
    next.set(owner, used + 1);
  }
  return next;
}

export function validatePaths(graph: WorkflowDefinition, index: WorkflowIndex): void {
  const loops = new Map(graph.loops?.map((loop) => [loop.id, loop]));
  const checked = new Map<string, readonly Traversals[]>();
  function visit(nodeId: string, inputs: StagePorts, traversals: Traversals, path: string): void {
    const ports = Object.keys(inputs)
      .sort()
      .map((port) => [port, inputs[port]?.required !== false]);
    const key = JSON.stringify([nodeId, ports]);
    const prior = checked.get(key) ?? [];
    // With the same input availability, additional remaining budget covers the same onward paths.
    // Exhaustion always ends at the separately validated terminal branch.
    if (prior.some((previous) => noMoreTraversals(previous, traversals))) {
      return;
    }
    checked.set(key, [
      ...prior.filter((previous) => !noMoreTraversals(traversals, previous)),
      traversals,
    ]);

    const { stage, outgoing } = workflowNode(index, nodeId);
    for (const edge of outgoing.values()) {
      const { outcome, route } = edge;
      if (route.kind === WorkflowRouteKind.Terminal) {
        continue;
      }
      const nextTraversals = advanceTraversalCounts(edge, route, loops, traversals);
      if (nextTraversals === undefined) {
        continue;
      }
      const result = stage.outcomes[outcome];
      if (result === undefined) {
        throw new Error(`Unregistered outcome ${edgeName(edge)}`);
      }
      const nextPath = `${path} -> ${edgeName(edge)} -> ${route.to}`;
      const nextInputs = bindInputs(
        index,
        route,
        {
          [BindingSourceKind.RunInput]: graph.runInputs,
          [BindingSourceKind.InvocationInput]: inputs,
          [BindingSourceKind.ResultOutput]: result.outputs,
        },
        nextPath,
      );
      visit(route.to, nextInputs, nextTraversals, nextPath);
    }
  }

  for (const entry of graph.entries) {
    const path = `entry ${entry.id} -> ${entry.to}`;
    const inputs = bindInputs(
      index,
      entry,
      {
        [BindingSourceKind.RunInput]: graph.runInputs,
        [BindingSourceKind.EntryInput]: entry.inputs,
      },
      path,
    );
    visit(entry.to, inputs, new Map(), path);
  }
}
