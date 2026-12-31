import type { PhaseHandler } from "@earendil-works/pi-durable";
import { editCandidate } from "./attempt.js";
import { stoppedOutcome, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import type { DeliveryResult } from "./durable-result.js";
import {
  commitImplementation,
  failImplementation,
  implementationWorkspace,
  prepareImplementation,
} from "./implementation-state.js";
import { RoleCompletion } from "./inference-denial.js";
import { pilotBudgetedRole } from "./pilot-auth.js";
import { readRun } from "./workflow-state.js";

/** Runs the current authorized writer on the pinned base or the verified prerequisite. */
export const implementDelivery: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "implement" }>,
  DeliveryPhase,
  DeliveryResult,
  object
> = async (task, runtime, context) => {
  const state = await readRun(runtime, runtime.conversationId, context);
  if (!state.plan) {
    throw new Error("Missing accepted Plan");
  }
  const execution = await prepareImplementation(
    state,
    runtime,
    context,
    task.restarts ?? 0,
    task.state.checkpoint.prerequisiteDigest,
  );
  if (!execution) {
    await runtime.commit(() => stoppedOutcome, context);
    return;
  }
  const plan = state.plan.accepted;
  const implemented = await pilotBudgetedRole(
    state,
    runtime,
    context,
    async (inputs) => {
      const root = await implementationWorkspace(state, execution, runtime, context);
      return editCandidate(
        { ...inputs, original: state.prerequisite?.candidate.digest ?? inputs.original },
        root,
        plan,
        execution,
      );
    },
    (tx) => failImplementation(tx, runtime.conversationId, execution),
  );
  if (implemented.kind === RoleCompletion.Stopped) {
    await runtime.commit(() => stoppedOutcome, context);
    return;
  }
  if (implemented.kind !== RoleCompletion.Completed) {
    return;
  }
  await runtime.commit(async (tx) => {
    await commitImplementation(tx, runtime.conversationId, execution, implemented.value);
    return { status: TaskStatus.Running, checkpoint: { phase: "review-a" } };
  }, context);
};
