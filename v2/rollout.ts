import { randomUUID } from "node:crypto";
import { defineTask, type TaskId } from "@earendil-works/pi-durable";
import { WorkflowRouteKind } from "../src/controller/workflow/definition.js";
import { artifactDigest } from "./bindings.js";
import { TaskOutcomeStatus, TaskOwner, TaskStatus } from "./durable-contract.js";
import {
  Health,
  observe,
  Retry,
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
import { requireTraversals, retry, shouldRetry, type Traversal } from "./rollout-loop.js";

/** Returns the watcher evidence and the only permitted effect, a simulated rollback receipt. */
function finish(
  watched: ReturnType<typeof observe>,
  terminal: ReturnType<typeof route>,
  judgments: Judgment[],
  traversals: Traversal[],
  grant?: RollbackGrant,
  exhaustedHeader?: string,
) {
  if (terminal.kind !== WorkflowRouteKind.Terminal) {
    throw new Error("Expected a terminal rollout disposition");
  }
  const result = {
    ...watched,
    judgments,
    traversals,
    ...(exhaustedHeader && { exhaustedHeader }),
    status: terminal.status,
    ...(grant && { rollback: { grant, observationDigest: artifactDigest(watched) } }),
  };
  return {
    status: TaskStatus.Terminal,
    outcome: { status: TaskOutcomeStatus.Completed, result },
  } as const;
}

/** The root waits on a concrete child, preserving earlier returns across later call sites. */
type RolloutPhase = { traversals: Traversal[] } & (
  | { phase: "watch" }
  | { phase: "judge"; site: Site; watched: ReturnType<typeof observe>; judgments: Judgment[] }
  | { phase: "return"; call: JudgeCall; id: TaskId<Judgment>; judgments: Judgment[] }
  | { phase: "rollback"; watched: ReturnType<typeof observe>; judgments: Judgment[] }
);

/** Native terminal evidence for a simulated, never externally executed, rollout. */
export type SimulatedRolloutResult = ReturnType<typeof finish>["outcome"]["result"];

/** Runs the registered read-only watcher in the native owner, without a provider or release adapter. */
export const RolloutTask = defineTask<
  ReturnType<typeof rolloutInput>,
  RolloutPhase,
  SimulatedRolloutResult
>({
  name: "sdlc.simulated-rollout",
  version: 1,
  initial: () => ({ phase: "watch", traversals: [] }),
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: TaskStatus.Terminal, outcome: { status: TaskOutcomeStatus.Aborted } }),
      context,
    );
  },
  phases: {
    watch: async (task, runtime, context) => {
      const { traversals } = task.state.checkpoint;
      requireTraversals(task.input, task.id, traversals);
      const watched = observe(task.input, task.id, traversals);
      const next = route(watch.id, WatchOutcome.Observed);
      if (next.kind !== WorkflowRouteKind.Stage || next.to !== Site.Primary) {
        throw new Error("Invalid watcher route");
      }
      await runtime.commit(
        () => ({
          status: TaskStatus.Running,
          checkpoint: { phase: "judge", site: Site.Primary, watched, judgments: [], traversals },
        }),
        context,
      );
    },
    judge: async (task, runtime, context) => {
      const { site, judgments, watched, traversals } = task.state.checkpoint;
      requireTraversals(task.input, task.id, traversals);
      requireJudgments(watched, judgments, site === Site.Primary ? [] : [Site.Primary]);
      if (artifactDigest(watched) !== artifactDigest(observe(task.input, task.id, traversals))) {
        throw new Error("Stale watcher output");
      }
      const call = {
        site,
        retry: shouldRetry(task.input, traversals, site, watched),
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
          checkpoint: { phase: "return", call, id, judgments, traversals },
        };
      }, context);
    },
    return: async (task, runtime, context) => {
      const { call, id, judgments, traversals } = task.state.checkpoint;
      requireTraversals(task.input, task.id, traversals);
      const expected = observe(task.input, task.id, traversals);
      requireJudgments(expected, judgments, call.site === Site.Primary ? [] : [Site.Primary]);
      if (
        call.caller !== task.id ||
        call.retry !== shouldRetry(task.input, traversals, call.site, expected) ||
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
        if (decision.outcome === Retry) {
          const pass = retry(task.input, traversals, call.site, watched, history);
          if (pass.exhausted) {
            return finish(watched, pass.exhausted, history, traversals, undefined, pass.header);
          }
          if (pass.header === watch.id) {
            return {
              status: TaskStatus.Running,
              checkpoint: { phase: "watch", traversals: pass.history },
            };
          }
          if (pass.header !== Site.Primary) {
            throw new Error("Invalid retry header");
          }
          return {
            status: TaskStatus.Running,
            checkpoint: {
              phase: "judge",
              site: Site.Primary,
              judgments: [],
              traversals: pass.history,
              watched: observe(task.input, task.id, pass.history),
            },
          };
        }
        if (next.kind === WorkflowRouteKind.Terminal) {
          return finish(watched, next, history, traversals);
        }
        if (next.to === Site.Confirm) {
          return {
            status: TaskStatus.Running,
            checkpoint: {
              phase: "judge",
              site: Site.Confirm,
              watched,
              judgments: history,
              traversals,
            },
          };
        }
        if (next.to !== rollback.id) {
          throw new Error("Unknown Judge route");
        }
        return {
          status: TaskStatus.Running,
          checkpoint: { phase: "rollback", watched, judgments: history, traversals },
        };
      }, context);
    },
    rollback: async (task, runtime, context) => {
      const { watched, judgments, traversals } = task.state.checkpoint;
      requireTraversals(task.input, task.id, traversals);
      requireJudgments(watched, judgments, [Site.Primary, Site.Confirm]);
      const { grant } = task.input;
      const { release, rollout, environment, outcome } = watched.observation;
      const expected = observe(task.input, task.id, traversals);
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
        () => finish(watched, next, judgments, traversals, permitted ? grant : undefined),
        context,
      );
    },
  },
});
