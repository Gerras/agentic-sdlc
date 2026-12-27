import type { PhaseHandler } from "@earendil-works/pi-durable";
import type { Acceptance } from "./acceptance.js";
import { planTask } from "./delivery.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import { RoleCompletion } from "./inference-denial.js";
import { pilotBudgetedRole } from "./pilot-auth.js";
import { riskHandoff } from "./risk.js";
import { RunStatus, readRun, writeRun } from "./workflow-state.js";

/** Stops unsupported risk before opening a session, otherwise commits the Plan and successor. */
export const planDelivery: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "plan" }>,
  DeliveryPhase,
  Acceptance | null,
  object
> = async (_task, runtime, context) => {
  const state = await readRun(runtime, runtime.conversationId, context);
  const handoff = riskHandoff(state.admission.risk.level);
  if (handoff) {
    state.status = RunStatus.Unverified;
    state.reason = handoff;
    await runtime.commit(async (tx) => {
      await writeRun(tx, runtime.conversationId, state);
      return {
        status: TaskStatus.Terminal,
        outcome: { status: TaskOutcomeStatus.Completed, result: null },
      };
    }, context);
    return;
  }
  const planned = await pilotBudgetedRole(state, runtime, context, planTask);
  if (planned.kind !== RoleCompletion.Completed) {
    return;
  }
  state.plan = planned.value;
  await runtime.commit(async (tx) => {
    await writeRun(tx, runtime.conversationId, state);
    return { status: TaskStatus.Running, checkpoint: { phase: "implement" } };
  }, context);
};
