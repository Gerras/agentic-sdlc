import {
  type StageRoute,
  type WorkflowDefinition,
  type WorkflowLoop,
  WorkflowRouteKind,
} from "./definition.js";
import {
  edgeName,
  validateTraversalLimit,
  type WorkflowIndex,
  workflowNode,
} from "./workflow-index.js";

type IndexedLoop = Omit<WorkflowLoop, "members"> & { readonly members: ReadonlySet<string> };

function checkNesting(loop: IndexedLoop, other: IndexedLoop): void {
  if (loop.header === other.header) {
    throw new Error(`Loops ${other.id} and ${loop.id} share header ${loop.header}`);
  }
  let shared = 0;
  for (const member of loop.members) {
    if (other.members.has(member)) {
      shared += 1;
    }
  }
  const strictlyNested =
    loop.members.size !== other.members.size &&
    shared === Math.min(loop.members.size, other.members.size);
  if (shared !== 0 && !strictlyNested) {
    throw new Error(`Loops ${other.id} and ${loop.id} must be disjoint or strictly nested`);
  }
}

function indexLoops(declarations: readonly WorkflowLoop[], index: WorkflowIndex) {
  const loops = new Map<string, IndexedLoop>();
  const memberships = new Map<string, IndexedLoop[]>();
  for (const loop of declarations) {
    const { id, header } = loop;
    if (id.trim().length === 0 || loops.has(id)) {
      throw new Error(`Invalid or duplicate workflow loop ${JSON.stringify(id)}`);
    }
    const members = new Set(loop.members);
    if (members.size !== loop.members.length) {
      throw new Error(`Loop ${id} has duplicate members`);
    }
    if (!members.has(header)) {
      throw new Error(`Loop ${id} must include its header ${header} among its members`);
    }
    validateTraversalLimit(loop.limit, `Loop ${id}`);

    const resolved = { ...loop, members };
    for (const member of members) {
      if (!index.has(member)) {
        throw new Error(`Loop ${id} references unknown member ${member}`);
      }
      const containing = memberships.get(member) ?? [];
      containing.push(resolved);
      memberships.set(member, containing);
    }
    for (const other of loops.values()) {
      checkNesting(resolved, other);
    }
    loops.set(id, resolved);
  }
  for (const containing of memberships.values()) {
    containing.sort((first, second) => first.members.size - second.members.size);
  }
  return { loops, memberships };
}

function namedBackEdge(
  route: StageRoute,
  label: string,
  loops: ReadonlyMap<string, IndexedLoop>,
  owner: IndexedLoop | undefined,
): IndexedLoop | undefined {
  if (route.backEdge === undefined) {
    return undefined;
  }
  const loop = loops.get(route.backEdge);
  if (loop === undefined) {
    throw new Error(`${label} names unknown loop ${JSON.stringify(route.backEdge)}`);
  }
  if (owner === undefined) {
    throw new Error(
      `Loop ${loop.id}: ${label} must start inside the loop and return to header ${loop.header}`,
    );
  }
  if (owner !== loop) {
    throw new Error(
      `Loop ${owner.id}: ${label} names loop ${loop.id}, but the innermost owner requires header ${owner.header}`,
    );
  }
  if (route.to !== loop.header) {
    throw new Error(`Loop ${loop.id}: ${label} must return to header ${loop.header}`);
  }
  return loop;
}

function validateMemberReachability(loop: IndexedLoop, index: WorkflowIndex): void {
  const reached = new Set([loop.header]);
  // Set iteration visits members discovered from earlier nodes in the walk.
  for (const member of reached) {
    for (const { route } of workflowNode(index, member).outgoing.values()) {
      if (route.kind === WorkflowRouteKind.Stage && loop.members.has(route.to)) {
        reached.add(route.to);
      }
    }
  }
  for (const member of loop.members) {
    if (!reached.has(member)) {
      throw new Error(`Loop ${loop.id} cannot reach member ${member} from header ${loop.header}`);
    }
  }
}

export function validateLoopTopology(graph: WorkflowDefinition, index: WorkflowIndex): void {
  const { loops, memberships } = indexLoops(graph.loops ?? [], index);
  const bounded = new Set<string>();
  for (const { id, to } of graph.entries) {
    for (const loop of memberships.get(to) ?? []) {
      if (to !== loop.header) {
        throw new Error(
          `Loop ${loop.id}: entry ${id} -> ${to} must enter at header ${loop.header}`,
        );
      }
    }
  }

  for (const edge of graph.transitions) {
    const { from, route } = edge;
    if (route.kind !== WorkflowRouteKind.Stage) {
      continue;
    }
    const label = `edge ${edgeName(edge)} -> ${route.to}`;
    if (graph.loops === undefined) {
      if (route.backEdge !== undefined) {
        throw new Error(
          `Workflow ${label} declares a back edge without structured loop declarations`,
        );
      }
      continue;
    }
    if (route.limit !== undefined) {
      throw new Error(`Workflow ${label} uses a legacy traversal limit with structured loops`);
    }

    const owner = memberships.get(from)?.[0];
    const named = namedBackEdge(route, label, loops, owner);
    if (named !== undefined) {
      bounded.add(named.id);
    }
    for (const loop of memberships.get(route.to) ?? []) {
      if (!loop.members.has(from)) {
        if (route.to !== loop.header) {
          throw new Error(`Loop ${loop.id}: ${label} must enter at header ${loop.header}`);
        }
      } else if (route.to === loop.header && named !== loop) {
        if (owner !== undefined && owner !== loop) {
          throw new Error(
            `Loop ${owner.id}: ${label} cannot jump to enclosing header ${loop.header}; expected header ${owner.header}`,
          );
        }
        throw new Error(
          `Loop ${loop.id}: ${label} must declare a back edge to header ${loop.header}`,
        );
      }
    }
  }

  for (const loop of loops.values()) {
    if (!bounded.has(loop.id)) {
      throw new Error(`Loop ${loop.id} needs a back edge to header ${loop.header}`);
    }
    validateMemberReachability(loop, index);
  }
}
