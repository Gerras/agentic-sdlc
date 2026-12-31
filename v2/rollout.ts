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
const inputs = { rollout: { type: "rollout@1" } };
const result = { outputs: { observation: { type: "observation@1" } } };
const workflow = validateWorkflow(
  {
    id: "simulated-rollout",
    version: 1,
    runInputs: inputs,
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
    nodes: [{ id: watch.id, stage: watch }],
    transitions: Object.values(Health).map((outcome) => ({
      from: watch.id,
      outcome,
      route: {
        kind: WorkflowRouteKind.Terminal,
        status:
          outcome === Health.Healthy
            ? WorkflowTerminalStatus.Completed
            : WorkflowTerminalStatus.Blocked,
      },
    })),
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
  ],
);
const pin = artifactDigest(workflow);

/** Validates the selected release before binding its immutable native task input. */
export function rolloutInput(target: Rollout) {
  if (
    !target.release.trim() ||
    !target.rollout.trim() ||
    !target.environment.trim() ||
    (target.observed !== null && typeof target.observed !== "boolean")
  ) {
    throw new Error("Invalid simulated rollout");
  }
  return { pin, target };
}

/** Classifies only the supplied observation and takes the declared route for that outcome. */
function observe(input: ReturnType<typeof rolloutInput>, runId: number, invocationId: number) {
  if (input.pin !== pin) {
    throw new Error("Unsupported simulated rollout pin");
  }
  const { target } = rolloutInput(input.target);
  let outcome: Health = Health.Inconclusive;
  if (target.observed !== null) {
    outcome = target.observed ? Health.Healthy : Health.Unhealthy;
  }
  const route = workflow.graph.transitions.find((edge) => edge.outcome === outcome)?.route;
  if (route?.kind !== WorkflowRouteKind.Terminal) {
    throw new Error("Missing watcher disposition");
  }
  return {
    runId,
    invocationId,
    observation: { ...target, outcome },
    status: route.status,
  };
}

/** Runs the registered read-only watcher in the native owner, without a provider or release adapter. */
export const RolloutTask = defineTask<
  ReturnType<typeof rolloutInput>,
  { phase: "watch" },
  ReturnType<typeof observe>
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
      const result = observe(task.input, runtime.conversationId, task.id);
      await runtime.commit(
        () => ({
          status: TaskStatus.Terminal,
          outcome: { status: TaskOutcomeStatus.Completed, result },
        }),
        context,
      );
    },
  },
});
