import { randomUUID } from "node:crypto";
import { defineTask, type TaskId } from "@earendil-works/pi-durable";
import { WorkflowRouteKind } from "../src/controller/workflow/definition.js";
import { artifactDigest } from "./bindings.js";
import { TaskOutcomeStatus, TaskOwner, TaskStatus } from "./durable-contract.js";
import {
  Health,
  observe,
  type RollbackGrant,
  RollbackOutcome,
  rollback,
  type rolloutInput,
  route,
  Site,
  WatchOutcome,
  watch,
} from "./rollout-contract.js";
import {
  type JudgeCall,
  JudgeTask,
  type Judgment,
  judgeReturn,
  requireJudgments,
} from "./rollout-judge.js";

/** Returns the watcher evidence and the only permitted effect, a simulated rollback receipt. */
function finish(
  watched: ReturnType<typeof observe>,
  terminal: ReturnType<typeof route>,
  judgments: Judgment[],
  grant?: RollbackGrant,
) {
  if (terminal.kind !== WorkflowRouteKind.Terminal) {
    throw new Error("Expected a terminal rollout disposition");
  }
  const result = {
    ...watched,
    judgments,
    status: terminal.status,
    ...(grant && { rollback: { grant, observationDigest: artifactDigest(watched) } }),
  };
  return {
    status: TaskStatus.Terminal,
    outcome: { status: TaskOutcomeStatus.Completed, result },
  } as const;
}

/** The root waits on a concrete child, preserving earlier returns across later call sites. */
type RolloutPhase =
  | { phase: "watch" }
  | { phase: "judge"; site: Site; watched: ReturnType<typeof observe>; judgments: Judgment[] }
  | { phase: "return"; call: JudgeCall; id: TaskId<Judgment>; judgments: Judgment[] }
  | { phase: "rollback"; watched: ReturnType<typeof observe>; judgments: Judgment[] };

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
      const watched = observe(task.input, task.id);
      const next = route(watch.id, WatchOutcome.Observed);
      if (next.kind !== WorkflowRouteKind.Stage || next.to !== Site.Primary) {
        throw new Error("Invalid watcher route");
      }
      await runtime.commit(
        () => ({
          status: TaskStatus.Running,
          checkpoint: { phase: "judge", site: Site.Primary, watched, judgments: [] },
        }),
        context,
      );
    },
    judge: async (task, runtime, context) => {
      const { site, judgments, watched } = task.state.checkpoint;
      requireJudgments(watched, judgments, site === Site.Primary ? [] : [Site.Primary]);
      if (artifactDigest(watched) !== artifactDigest(observe(task.input, task.id))) {
        throw new Error("Stale watcher output");
      }
      const call = {
        site,
        invocation: randomUUID(),
        caller: task.id,
        watched,
        pin: task.input.pin,
      };
      await runtime.commit(async (tx) => {
        const id = await tx.createTask(JudgeTask, call, {
          ownership: { kind: TaskOwner.Task, taskId: task.id },
        });
        return {
          status: TaskStatus.Waiting,
          on: [id],
          policy: "allSettled",
          checkpoint: { phase: "return", call, id, judgments },
        };
      }, context);
    },
    return: async (task, runtime, context) => {
      const { call, id, judgments } = task.state.checkpoint;
      const expected = observe(task.input, task.id);
      requireJudgments(expected, judgments, call.site === Site.Primary ? [] : [Site.Primary]);
      if (
        call.caller !== task.id ||
        artifactDigest(expected) !== artifactDigest(call.watched) ||
        judgments.some((item) => item.callId === id)
      ) {
        throw new Error("Stale Judge call");
      }
      const { observation: watched, decision } = judgeReturn(
        call,
        id,
        task.state.wake,
        await runtime.getTask(id, context),
      );
      const next = route(call.site, decision.outcome);
      const history = [...judgments, decision];
      await runtime.commit(() => {
        if (next.kind === WorkflowRouteKind.Terminal) {
          return finish(watched, next, history);
        }
        if (next.to === Site.Confirm) {
          return {
            status: TaskStatus.Running,
            checkpoint: { phase: "judge", site: Site.Confirm, watched, judgments: history },
          };
        }
        if (next.to !== rollback.id) {
          throw new Error("Unknown Judge route");
        }
        return {
          status: TaskStatus.Running,
          checkpoint: { phase: "rollback", watched, judgments: history },
        };
      }, context);
    },
    rollback: async (task, runtime, context) => {
      const { watched, judgments } = task.state.checkpoint;
      requireJudgments(watched, judgments, [Site.Primary, Site.Confirm]);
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
      await runtime.commit(
        () => finish(watched, next, judgments, permitted ? grant : undefined),
        context,
      );
    },
  },
});
