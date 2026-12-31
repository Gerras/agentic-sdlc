import { WorkflowRouteKind } from "../src/controller/workflow/definition.js";
import { artifactDigest } from "./bindings.js";
import {
  Health,
  Loop,
  observe,
  Retry,
  type rolloutInput,
  route,
  Site,
  workflow,
} from "./rollout-contract.js";
import { type Judgment, requireJudgments } from "./rollout-judge.js";

/** Gets the pinned limit for the named loop owned by this edge. */
export function loopFor(edge: string) {
  const loop = workflow.graph.loops?.find((item) => item.id === edge);
  if (!loop) {
    throw new Error("Unknown simulated loop");
  }
  return loop;
}

/** Each committed edge retains the observation and calls that spent one traversal. */
export type Traversal = {
  loop: string;
  activation: number;
  watched: ReturnType<typeof observe>;
  judgments: Judgment[];
};

/** The outer entry determines the current inner activation. Total spend is the receipt count. */
function allowance(history: Traversal[]) {
  const outer = history.filter(({ loop }) => loop === Loop.Outer).length;
  const activation = outer + 1;
  const inner = history.filter(
    (item) => item.loop === Loop.Inner && item.activation === activation,
  ).length;
  return { activation, outer, inner };
}

/** A new sample can only follow an inconclusive decision at the appropriate header. */
export function shouldRetry(
  input: ReturnType<typeof rolloutInput>,
  history: Traversal[],
  site: Site,
  watched: ReturnType<typeof observe>,
) {
  return (
    watched.observation.outcome === Health.Inconclusive &&
    input.rechecks.length > history.length &&
    (site === Site.Confirm || allowance(history).inner === 0)
  );
}

/** Revalidates the observation, earlier charges and exact call sites before issuing new work. */
export function requireTraversals(
  input: ReturnType<typeof rolloutInput>,
  owner: number,
  history: Traversal[],
) {
  if (history.length > input.maximum) {
    throw new Error("Invalid rollout traversal spend");
  }
  for (const [index, entry] of history.entries()) {
    const prior = history.slice(0, index);
    const current = allowance(prior);
    const sites = entry.loop === Loop.Inner ? [Site.Primary] : [Site.Primary, Site.Confirm];
    requireJudgments(entry.watched, entry.judgments, sites, true);
    const last = entry.judgments.at(-1);
    if (
      entry.activation !== current.activation ||
      last?.outcome !== Retry ||
      !shouldRetry(input, prior, last.site, entry.watched) ||
      route(last.site, last.outcome).kind !== WorkflowRouteKind.Stage ||
      entry.loop !== (last.site === Site.Primary ? Loop.Inner : Loop.Outer) ||
      artifactDigest(entry.watched) !== artifactDigest(observe(input, owner, prior)) ||
      (entry.loop === Loop.Inner ? current.inner : current.outer) >=
        loopFor(entry.loop).limit.maxTraversals
    ) {
      throw new Error("Invalid rollout traversal receipt");
    }
  }
}

/** Applies a declared retry or its exhaustion route without issuing an uncharged successor. */
export function retry(
  input: ReturnType<typeof rolloutInput>,
  history: Traversal[],
  site: Site,
  watched: ReturnType<typeof observe>,
  judgments: Judgment[],
) {
  const edge = route(site, Retry);
  if (edge.kind !== WorkflowRouteKind.Stage || !edge.backEdge) {
    throw new Error("Missing rollout back edge");
  }
  const loop = loopFor(edge.backEdge);
  const { activation, inner, outer } = allowance(history);
  const used = loop.id === Loop.Inner ? inner : outer;
  if (history.length >= input.maximum || used >= loop.limit.maxTraversals) {
    return { exhausted: loop.limit.exhausted, header: loop.header };
  }
  const traversal = { loop: loop.id, activation, watched, judgments };
  return { header: loop.header, history: [...history, traversal] };
}
