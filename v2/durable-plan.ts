import type { PhaseHandler } from "@earendil-works/pi-durable";
import { RiskLevel } from "../src/controller/policy/contracts.js";
import type { Acceptance } from "./acceptance.js";
import { architectureApproved, reviewArchitecture } from "./architecture.js";
import { planTask } from "./delivery.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import { RoleCompletion } from "./inference-denial.js";
import { pilotBudgetedRole } from "./pilot-auth.js";
import { riskSummary } from "./risk.js";
import { RunStatus, readRun, writeRun } from "./workflow-state.js";

/** Reviews local high-risk designs and stops before Plan until every later gate is available. */
export const planDelivery: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "plan" }>,
  DeliveryPhase,
  Acceptance | null,
  object
> = async (_task, runtime, context) => {
  const state = await readRun(runtime, runtime.conversationId, context);
  const { risk, pilot } = state.admission;
  if (risk.level === RiskLevel.High && !pilot) {
    const reviewed = await pilotBudgetedRole(state, runtime, context, reviewArchitecture);
    if (reviewed.kind !== RoleCompletion.Completed) {
      return;
    }
    state.architecture = reviewed.value;
  }
  if (risk.level === RiskLevel.High || risk.level === RiskLevel.Critical) {
    state.status = RunStatus.Unverified;
    const approved = state.architecture ? architectureApproved(state) : undefined;
    const reason = riskSummary(risk, approved)?.handoff;
    if (reason) {
      state.reason = reason;
    }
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
