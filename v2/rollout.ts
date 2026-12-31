import { defineTask } from "@earendil-works/pi-durable";
import { WorkflowRouteKind } from "../src/controller/workflow/definition.js";
import { artifactDigest } from "./bindings.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import {
  Health,
  observe,
  type RollbackGrant,
  RollbackOutcome,
  rollback,
  type rolloutInput,
  route,
  watch,
} from "./rollout-contract.js";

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
