import type { PhaseHandler } from "@earendil-works/pi-durable";
import { RiskLevel } from "../src/controller/policy/contracts.js";
import { architectureApproved, requireArchitecture, reviewArchitecture } from "./architecture.js";
import { parkCritical, requireCriticalApproval } from "./critical.js";
import { plannedResult, planTask, requireCurrentPlan, requirePlanningScope } from "./delivery.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import type { DeliveryResult } from "./durable-result.js";
import { Budget, budgetSummary } from "./inference-budget.js";
import { RoleCompletion } from "./inference-denial.js";
import { pilotBudgetedRole } from "./pilot-auth.js";
import { parkPlan } from "./plan-decision.js";
import { requiresArchitecture, riskSummary } from "./risk.js";
import { RunStatus, readRun, writeRun } from "./workflow-state.js";

/** Commits Architecture with its Plan checkpoint before dispatching a separate session. */
export const planDelivery: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "plan" }>,
  DeliveryPhase,
  DeliveryResult,
  object
> = async (task, runtime, context) => {
  const state = await readRun(runtime, runtime.conversationId, context);
  const { risk, pilot } = state.admission;
  if (state.admission.planningOnly || state.admission.planSource) {
    requirePlanningScope(state.admission);
  }
  if (state.admission.planSource) {
    requireCurrentPlan(state);
    await runtime.commit(
      () => ({ status: TaskStatus.Running, checkpoint: { phase: "implement" } }),
      context,
    );
    return;
  }
  const { architectureInvocationId, criticalKey } = task.state.checkpoint;
  const critical = risk.level === RiskLevel.Critical && !pilot;
  if (critical && !criticalKey && state.decisions.length === 0) {
    const next = parkCritical(state);
    await runtime.commit(async (tx) => {
      await writeRun(tx, runtime.conversationId, state);
      return next;
    }, context);
    return;
  }
  if (critical && criticalKey !== requireCriticalApproval(state)) {
    throw new Error("Stale critical edit checkpoint");
  }
  if (
    requiresArchitecture(risk.level) &&
    !pilot &&
    !architectureInvocationId &&
    !state.architecture
  ) {
    const reviewed = await pilotBudgetedRole(state, runtime, context, (inputs) =>
      reviewArchitecture(inputs, criticalKey),
    );
    if (reviewed.kind !== RoleCompletion.Completed) {
      return;
    }
    state.architecture = reviewed.value;
    if (architectureApproved(state)) {
      await runtime.commit(async (tx) => {
        await writeRun(tx, runtime.conversationId, state);
        return {
          status: TaskStatus.Running,
          checkpoint: {
            phase: "plan",
            ...(criticalKey ? { criticalKey } : {}),
            architectureInvocationId: reviewed.value.receipt.invocationId,
          },
        };
      }, context);
      process.stderr.write(`Architecture approved ${state.admission.runId} PID ${process.pid}\n`);
      return;
    }
  }
  if (requiresArchitecture(risk.level) && !architectureInvocationId) {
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
  const design = requireArchitecture(state);
  if (architectureInvocationId !== design?.binding.invocationId) {
    throw new Error("Stale Architecture checkpoint");
  }
  const planned = await pilotBudgetedRole(state, runtime, context, (inputs) =>
    planTask(inputs, undefined, design),
  );
  if (planned.kind !== RoleCompletion.Completed) {
    return;
  }
  state.plan = planned.value;
  await runtime.commit(async (tx) => {
    if (state.admission.planningOnly) {
      state.status = RunStatus.Planned;
      const result = plannedResult(state, await tx.doc(Budget, runtime.conversationId));
      await writeRun(tx, runtime.conversationId, state);
      return {
        status: TaskStatus.Terminal,
        outcome: { status: TaskOutcomeStatus.Completed, result },
      };
    }
    const next = state.admission.awaitPlanApproval
      ? parkPlan(state, budgetSummary(await tx.doc(Budget, runtime.conversationId)).remaining)
      : ({ status: TaskStatus.Running, checkpoint: { phase: "implement" } } as const);
    await writeRun(tx, runtime.conversationId, state);
    return next;
  }, context);
};
