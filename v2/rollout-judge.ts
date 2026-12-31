import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineTask,
  type TaskId,
  type TaskRecord,
  type WakeReason,
} from "@earendil-works/pi-durable";
import { artifactDigest } from "./bindings.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { Health, type observe, pin, Retry, Site } from "./rollout-contract.js";

/** A native call is scoped to one run, caller invocation and return point. */
export type JudgeCall = {
  site: Site;
  retry: boolean;
  caller: number;
  invocation: string;
  watched: ReturnType<typeof observe>;
  pin: string;
};

/** Identifies the exact two-stage child independently of the verdict's content. */
export type Judgment = {
  callId: number;
  site: Site;
  invocation: string;
  binding: string;
  outcome: Health | typeof Retry;
};

/** Rejects a wrong owner or altered workflow before either Judge phase runs. */
function binding(call: JudgeCall, owner: number | undefined, callId: number) {
  if (
    !call.watched.runId ||
    call.pin !== pin ||
    owner !== call.caller ||
    !Object.values(Site).includes(call.site) ||
    !call.invocation
  ) {
    throw new Error("Invalid Judge call");
  }
  return artifactDigest({ call, callId });
}

/** A Judge first binds the watcher's evidence, then returns a decision for that same call. */
export const JudgeTask = defineTask<
  JudgeCall,
  { phase: "inspect" } | { phase: "decide"; binding: string },
  Judgment
>({
  name: "sdlc.rollout-judge",
  version: 1,
  initial: () => ({ phase: "inspect" }),
  phases: {
    inspect: async (task, runtime, context) => {
      const digest = binding(task.input, task.owner, task.id);
      await runtime.commit(
        () => ({
          status: TaskStatus.Running,
          checkpoint: { phase: "decide", binding: digest },
        }),
        context,
      );
    },
    decide: async (task, runtime, context) => {
      const digest = binding(task.input, task.owner, task.id);
      if (digest !== task.state.checkpoint.binding) {
        throw new Error("Judge inputs changed");
      }
      const result = {
        callId: task.id,
        site: task.input.site,
        invocation: task.input.invocation,
        binding: digest,
        outcome: task.input.retry ? Retry : task.input.watched.observation.outcome,
      };
      await runtime.commit(
        () => ({
          status: TaskStatus.Terminal,
          outcome: { status: TaskOutcomeStatus.Completed, result },
        }),
        context,
      );
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: TaskStatus.Terminal, outcome: { status: TaskOutcomeStatus.Aborted } }),
      context,
    );
  },
});

/** A wake can release only the saved call even if another caller saw identical observation bytes. */
export function judgeReturn(
  call: JudgeCall,
  id: TaskId<Judgment>,
  wake: WakeReason | undefined,
  child: TaskRecord<JsonValue, JsonValue, Judgment> | undefined,
) {
  if (
    wake?.reason !== "tasks" ||
    wake.ended.length !== 1 ||
    wake.ended[0] !== id ||
    child?.id !== id ||
    child.owner !== call.caller ||
    child.kind !== JudgeTask.definition.name ||
    child.version !== JudgeTask.definition.version ||
    child.state.status !== TaskStatus.Terminal ||
    child.state.outcome.status !== TaskOutcomeStatus.Completed
  ) {
    throw new Error("Unexpected Judge return");
  }
  const { result } = child.state.outcome;
  if (
    result.callId !== id ||
    result.site !== call.site ||
    result.invocation !== call.invocation ||
    result.binding !== binding(call, child.owner, id) ||
    artifactDigest(call) !== artifactDigest(child.input) ||
    result.outcome !== (call.retry ? Retry : call.watched.observation.outcome)
  ) {
    throw new Error("Incompatible Judge result");
  }
  return { observation: call.watched, decision: result };
}

/** Verifies earlier call sites before releasing confirmation or rollback after a restart. */
export function requireJudgments(
  watched: JudgeCall["watched"],
  judgments: readonly Judgment[],
  sites: readonly Site[],
  traversal = false,
) {
  if (judgments.length !== sites.length) {
    throw new Error("Missing earlier Judge return");
  }
  for (const [index, result] of judgments.entries()) {
    const call = {
      site: result.site,
      retry: result.outcome === Retry,
      invocation: result.invocation,
      caller: watched.owner,
      watched,
      pin,
    };
    if (
      result.site !== sites[index] ||
      (result.outcome === Retry && (!traversal || index !== sites.length - 1)) ||
      result.binding !== binding(call, watched.owner, result.callId) ||
      (result.outcome === Retry
        ? watched.observation.outcome !== Health.Inconclusive
        : result.outcome !== watched.observation.outcome) ||
      judgments.some((other) => other !== result && other.callId === result.callId)
    ) {
      throw new Error("Stale earlier Judge return");
    }
  }
}
