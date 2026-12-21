import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskOutcome } from "@earendil-works/pi-durable";
import { TaskStatus } from "./durable-contract.js";
import type { readBudget } from "./inference-budget.js";
import { denialMessage, recordedDenial } from "./inference-denial.js";
import { type RunState, RunStatus, WriterExecutionStatus } from "./workflow-state.js";

/** Provides a stable budget blocker while preserving an interrupted or parked workflow state. */
export function exhaustedReason(budget: Awaited<ReturnType<typeof readBudget>>) {
  return budget.held > 0
    ? "Unresolved inference send holds the remaining capacity"
    : "Inference submission budget exhausted";
}
/** Derives the portable report from the authoritative Durable document. */
export function report(
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  blocked?: string,
  failure?: string,
) {
  if (!state.plan && !blocked && !failure) {
    throw new Error("Delivery has no accepted Plan");
  }
  const { admission } = state;
  const reportPath = join(admission.directory, "report.json");
  let status = state.status;
  if (blocked && status === RunStatus.Running) {
    status = RunStatus.BudgetBlocked;
  } else if (failure) {
    status = RunStatus.Unverified;
  }
  const output = {
    runId: admission.runId,
    requestKey: admission.requestKey,
    change: admission.change,
    task: admission.task.id,
    base: admission.base,
    requirementsDigest: admission.requirementsDigest,
    status,
    budget,
    budgetBlocker: blocked,
    fault: failure,
    plan: state.plan,
    attempts: state.attempts,
    activeCheck: state.activeCheck,
    repairs: state.repairs,
    workflowTask: state.workflowTask,
    repairTask: state.repairTask,
    executions: state.executions,
    implementations: state.implementations,
    decisions: state.decisions,
    pending: state.pending,
    reason: failure ?? blocked ?? state.reason,
    patchPath: state.attempts.at(-1)?.patchPath,
    reportPath,
  };
  writeFileSync(reportPath, JSON.stringify(output, null, 2));
  return output;
}

/** Projects the persisted native failure (including a denied Repair child) into the run report. */
export async function failedReport(
  harness: Harness,
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  outcome: TaskOutcome<unknown>,
  context: Context,
) {
  let reason = `Delivery task ended: ${JSON.stringify(outcome)}`;
  let denial = recordedDenial(outcome);
  if (state.repairTask && state.executions.at(-1)?.status === WriterExecutionStatus.Failed) {
    const child = await harness.getTask(state.repairTask, context);
    if (child?.state.status === TaskStatus.Terminal) {
      reason += ` Repair task ended: ${JSON.stringify(child.state.outcome)}`;
      denial ??= recordedDenial(child.state.outcome);
    }
  }
  const unresolvedAtCeiling = budget.remaining === 0 && budget.held > 0;
  let blocker: string | undefined;
  if (unresolvedAtCeiling) {
    blocker = exhaustedReason(budget);
  } else if (denial) {
    blocker = denialMessage(denial);
  }
  if (blocker) {
    return report(state, budget, blocker, reason);
  }
  report(state, budget, undefined, reason);
  throw new Error(reason);
}
