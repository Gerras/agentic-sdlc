import { randomUUID } from "node:crypto";
import {
  BindingSourceKind,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";
import { artifactDigest } from "./bindings.js";

export const Health = {
  Healthy: "healthy",
  Unhealthy: "unhealthy",
  Inconclusive: "inconclusive",
} as const;
/** The simulated watcher retains uncertainty when no observation is available. */
export type Health = (typeof Health)[keyof typeof Health];

/** A fixture supplies only release identity and an observation, with no external capability. */
export type Rollout = {
  release: string;
  rollout: string;
  environment: string;
  observed: boolean | null;
};

export const Site = { Primary: "primary", Confirm: "confirm" } as const;
/** The two declared call sites use one common Judge contract. */
export type Site = (typeof Site)[keyof typeof Site];
const judge = { id: "judge", version: 1 };
export const watch = { id: "watch", version: 1 };
export const WatchOutcome = { Observed: "observed" } as const;
export const rollback = { id: "rollback", version: 1 };
export const RollbackOutcome = { Recorded: "recorded", Denied: "denied" } as const;
export const Retry = "retry" as const;
export const Loop = { Inner: "recheck", Outer: "observe-again" } as const;
const loopLimit = {
  maxTraversals: 1,
  exhausted: { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Escalated },
};
const runLimit = 3;
/** Authorizes a simulated rollback for one release and destination only. */
export type RollbackGrant = Pick<Rollout, "release" | "rollout" | "environment"> & {
  action: typeof rollback.id;
};
const inputs = { rollout: { type: "rollout@1" } };
const sample = { port: "rollout", source: { kind: BindingSourceKind.RunInput, port: "rollout" } };
const grantPort = { type: "rollback-grant@1", required: false } as const;
const result = { outputs: { observation: { type: "observation@1" } } };
const blocked = { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Blocked };
const completed = { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Completed };
const observed = {
  port: "observation",
  source: { kind: BindingSourceKind.ResultOutput, port: "observation" },
};
const judgment = { outputs: { ...result.outputs, decision: { type: "judgment@1" } } };
export const workflow = validateWorkflow(
  {
    id: "simulated-rollout",
    version: 1,
    runInputs: { ...inputs, grant: grantPort },
    loops: [
      { id: Loop.Inner, header: Site.Primary, members: [Site.Primary], limit: loopLimit },
      {
        id: Loop.Outer,
        header: watch.id,
        members: [watch.id, Site.Primary, Site.Confirm],
        limit: loopLimit,
      },
    ],
    entries: [
      {
        id: watch.id,
        to: watch.id,
        inputs: {},
        bindings: [sample],
      },
    ],
    nodes: [
      { id: watch.id, stage: watch },
      { id: Site.Primary, stage: judge },
      { id: Site.Confirm, stage: judge },
      { id: rollback.id, stage: rollback },
    ],
    transitions: [
      {
        from: watch.id,
        outcome: WatchOutcome.Observed,
        route: { kind: WorkflowRouteKind.Stage, to: Site.Primary, bindings: [observed] },
      },
      ...Object.values(Health).map((outcome) => ({
        from: Site.Primary,
        outcome,
        route: { kind: WorkflowRouteKind.Stage, to: Site.Confirm, bindings: [observed] },
      })),
      {
        from: Site.Primary,
        outcome: Retry,
        route: {
          kind: WorkflowRouteKind.Stage,
          to: Site.Primary,
          bindings: [observed, sample],
          backEdge: Loop.Inner,
        },
      },
      {
        from: Site.Confirm,
        outcome: Retry,
        route: {
          kind: WorkflowRouteKind.Stage,
          to: watch.id,
          bindings: [sample],
          backEdge: Loop.Outer,
        },
      },
      { from: Site.Confirm, outcome: Health.Healthy, route: completed },
      { from: Site.Confirm, outcome: Health.Inconclusive, route: blocked },
      {
        from: Site.Confirm,
        outcome: Health.Unhealthy,
        route: {
          kind: WorkflowRouteKind.Stage,
          to: rollback.id,
          bindings: [
            {
              port: "observation",
              source: { kind: BindingSourceKind.ResultOutput, port: "observation" },
            },
            { port: "grant", source: { kind: BindingSourceKind.RunInput, port: "grant" } },
          ],
        },
      },
      { from: rollback.id, outcome: RollbackOutcome.Recorded, route: completed },
      { from: rollback.id, outcome: RollbackOutcome.Denied, route: blocked },
    ],
  },
  [
    {
      ...watch,
      inputs,
      capabilities: [],
      outcomes: {
        [WatchOutcome.Observed]: result,
      },
    },
    {
      ...judge,
      inputs: { ...result.outputs, rollout: { ...inputs.rollout, required: false } },
      capabilities: [],
      outcomes: {
        [Health.Healthy]: judgment,
        [Health.Unhealthy]: judgment,
        [Health.Inconclusive]: judgment,
        [Retry]: judgment,
      },
    },
    {
      ...rollback,
      inputs: { ...result.outputs, grant: grantPort },
      capabilities: [],
      outcomes: {
        [RollbackOutcome.Recorded]: { outputs: { receipt: { type: "rollback@1" } } },
        [RollbackOutcome.Denied]: { outputs: {} },
      },
    },
  ],
);
export const pin = artifactDigest({ workflow, runLimit });

/** Validates the selected release before binding its immutable native task input. */
function observationInput(target: Rollout) {
  if (
    !target.release.trim() ||
    !target.rollout.trim() ||
    !target.environment.trim() ||
    (target.observed !== null && typeof target.observed !== "boolean")
  ) {
    throw new Error("Invalid simulated rollout");
  }
  const { release, rollout, environment, observed } = target;
  return { release, rollout, environment, observed };
}

/** Assigns a unique run identity once and keeps rollback authority separate from the sample. */
export function rolloutInput(
  target: Rollout,
  grant?: RollbackGrant,
  rechecks: Rollout["observed"][] = [],
  maximum = runLimit,
) {
  if (
    rechecks.some((value) => value !== null && typeof value !== "boolean") ||
    !Number.isSafeInteger(maximum) ||
    maximum < 1 ||
    maximum > runLimit
  ) {
    throw new Error("Invalid simulated traversal allowance or observation");
  }
  return {
    pin,
    runId: randomUUID(),
    target: observationInput(target),
    rechecks,
    maximum,
    ...(grant && { grant }),
  };
}

/** Classifies only the supplied observation and takes the declared route for that outcome. */
export function observe(
  input: ReturnType<typeof rolloutInput>,
  owner: number,
  history: readonly { loop: string; watched: { invocationId: string } }[],
) {
  if (input.pin !== pin) {
    throw new Error("Unsupported simulated rollout pin");
  }
  const spent = history.length;
  const prior = history.at(-1);
  const header = prior?.loop === Loop.Inner ? Site.Primary : watch.id;
  const observed = spent === 0 ? input.target.observed : input.rechecks[spent - 1];
  if (observed === undefined) {
    throw new Error("Missing simulated observation");
  }
  const target = observationInput({ ...input.target, observed });
  let outcome: Health = Health.Inconclusive;
  if (target.observed !== null) {
    outcome = target.observed ? Health.Healthy : Health.Unhealthy;
  }
  return {
    runId: input.runId,
    owner,
    invocationId: `${input.runId}:${header}:${spent}`,
    ...(header === Site.Primary && prior && { priorObservation: artifactDigest(prior.watched) }),
    spent,
    observation: { ...target, outcome },
  };
}

/** Resolves only a route declared by the validated simulation. */
export function route(from: string, outcome: string) {
  const edge = workflow.graph.transitions.find(
    (item) => item.from === from && item.outcome === outcome,
  );
  if (!edge) {
    throw new Error("Missing simulated rollout disposition");
  }
  return edge.route;
}
