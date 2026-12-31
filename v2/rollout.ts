import { randomUUID } from "node:crypto";
import { defineTask } from "@earendil-works/pi-durable";
import {
  BindingSourceKind,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";
import { artifactDigest } from "./bindings.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";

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

const watch = { id: "watch", version: 1 };
const rollback = { id: "rollback", version: 1 };
const RollbackOutcome = { Recorded: "recorded", Denied: "denied" } as const;
/** Authorizes a simulated rollback for one release and destination only. */
export type RollbackGrant = Pick<Rollout, "release" | "rollout" | "environment"> & {
  action: typeof rollback.id;
};
const inputs = { rollout: { type: "rollout@1" } };
const grantPort = { type: "rollback-grant@1", required: false } as const;
const result = { outputs: { observation: { type: "observation@1" } } };
const blocked = { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Blocked };
const completed = { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Completed };
const workflow = validateWorkflow(
  {
    id: "simulated-rollout",
    version: 1,
    runInputs: { ...inputs, grant: grantPort },
    entries: [
      {
        id: watch.id,
        to: watch.id,
        inputs: {},
        bindings: [
          { port: "rollout", source: { kind: BindingSourceKind.RunInput, port: "rollout" } },
        ],
      },
    ],
    nodes: [
      { id: watch.id, stage: watch },
      { id: rollback.id, stage: rollback },
    ],
    transitions: [
      { from: watch.id, outcome: Health.Healthy, route: completed },
      { from: watch.id, outcome: Health.Inconclusive, route: blocked },
      {
        from: watch.id,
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
        [Health.Healthy]: result,
        [Health.Unhealthy]: result,
        [Health.Inconclusive]: result,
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
const pin = artifactDigest(workflow);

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
export function rolloutInput(target: Rollout, grant?: RollbackGrant) {
  return { pin, runId: randomUUID(), target: observationInput(target), ...(grant && { grant }) };
}

/** Classifies only the supplied observation and takes the declared route for that outcome. */
function observe(input: ReturnType<typeof rolloutInput>, invocationId: number) {
  if (input.pin !== pin) {
    throw new Error("Unsupported simulated rollout pin");
  }
  const target = observationInput(input.target);
  let outcome: Health = Health.Inconclusive;
  if (target.observed !== null) {
    outcome = target.observed ? Health.Healthy : Health.Unhealthy;
  }
  return {
    runId: input.runId,
    invocationId,
    observation: { ...target, outcome },
  };
}

/** Resolves only a route declared by the validated simulation. */
function route(from: string, outcome: string) {
  const edge = workflow.graph.transitions.find(
    (item) => item.from === from && item.outcome === outcome,
  );
  if (!edge) {
    throw new Error("Missing simulated rollout disposition");
  }
  return edge.route;
}

/** Returns the watcher evidence and the only permitted effect, a simulated rollback receipt. */
function finish(
  watched: ReturnType<typeof observe>,
  terminal: ReturnType<typeof route>,
  grant?: RollbackGrant,
) {
  if (terminal.kind !== WorkflowRouteKind.Terminal) {
    throw new Error("Expected a terminal rollout disposition");
  }
  const result = {
    ...watched,
    status: terminal.status,
    ...(grant && { rollback: { grant, observationDigest: artifactDigest(watched) } }),
  };
  return {
    status: TaskStatus.Terminal,
    outcome: { status: TaskOutcomeStatus.Completed, result },
  } as const;
}

/** Carries the exact observation into the separate rollback decision. */
type RolloutPhase = { phase: "watch" } | { phase: "rollback"; watched: ReturnType<typeof observe> };

/** Runs the registered read-only watcher in the native owner, without a provider or release adapter. */
export const RolloutTask = defineTask<
  ReturnType<typeof rolloutInput>,
  RolloutPhase,
  ReturnType<typeof finish>["outcome"]["result"]
>({
  name: "sdlc.simulated-rollout",
  version: 1,
  initial: () => ({ phase: "watch" }),
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: TaskStatus.Terminal, outcome: { status: TaskOutcomeStatus.Aborted } }),
      context,
    );
  },
  phases: {
    watch: async (task, runtime, context) => {
      const result = observe(task.input, task.id);
      const { outcome } = result.observation;
      const next = route(watch.id, outcome);
      await runtime.commit(
        () =>
          next.kind === WorkflowRouteKind.Stage
            ? { status: TaskStatus.Running, checkpoint: { phase: "rollback", watched: result } }
            : finish(result, next),
        context,
      );
    },
    rollback: async (task, runtime, context) => {
      const { watched } = task.state.checkpoint;
      const { grant } = task.input;
      const { release, rollout, environment, outcome } = watched.observation;
      const expected = observe(task.input, task.id);
      if (outcome !== Health.Unhealthy || artifactDigest(watched) !== artifactDigest(expected)) {
        throw new Error("Stale rollout observation");
      }
      const permitted =
        grant?.action === rollback.id &&
        grant.release === release &&
        grant.rollout === rollout &&
        grant.environment === environment;
      const next = route(
        rollback.id,
        permitted ? RollbackOutcome.Recorded : RollbackOutcome.Denied,
      );
      await runtime.commit(() => finish(watched, next, permitted ? grant : undefined), context);
    },
  },
});
