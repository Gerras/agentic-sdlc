import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskOutcome } from "@earendil-works/pi-durable";
import { type Acceptance, committedAcceptanceBinding } from "./acceptance.js";
import { artifactDigest } from "./bindings.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { ReservationStatus, type readBudget } from "./inference-budget.js";
import { denialMessage, recordedDenial, recordedUnresolvedSend } from "./inference-denial.js";
import { publishFile, publishPatches } from "./publication.js";
import { type RunState, RunStatus, WriterExecutionStatus } from "./workflow-state.js";

/** Provides a stable budget blocker while preserving an interrupted or parked workflow state. */
export function exhaustedReason(budget: Awaited<ReturnType<typeof readBudget>>) {
  return budget.held > 0
    ? "Unresolved inference send holds the remaining capacity"
    : "Inference submission budget exhausted";
}
/** Publishes derived committed patches and the report by safe same-directory replacement. */
export function report(
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  blocked?: string,
  failure?: string,
  acceptance?: Acceptance,
) {
  if (!state.plan && !blocked && !failure && !state.authPending) {
    throw new Error("Delivery has no accepted Plan");
  }
  if (state.status === RunStatus.Accepted && !acceptance) {
    throw new Error("Missing native terminal acceptance binding");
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
    ...(admission.pilot ? { pilot: admission.pilot } : {}),
    status,
    acceptance,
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
    authPending: state.authPending,
    reason: failure ?? blocked ?? state.reason,
    patchPath: state.attempts.at(-1)?.patchPath,
    reportPath,
  };
  publishPatches(state);
  publishFile(
    admission.directory,
    reportPath,
    Buffer.from(JSON.stringify(output, null, 2), "utf8"),
  );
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
  let unresolved = recordedUnresolvedSend(outcome);
  if (state.repairTask && state.executions.at(-1)?.status === WriterExecutionStatus.Failed) {
    const child = await harness.getTask(state.repairTask, context);
    if (child?.state.status === TaskStatus.Terminal) {
      reason += ` Repair task ended: ${JSON.stringify(child.state.outcome)}`;
      denial ??= recordedDenial(child.state.outcome);
      unresolved ??= recordedUnresolvedSend(child.state.outcome);
    }
  }
  const unresolvedAtCeiling =
    budget.remaining === 0 &&
    budget.reservations.some(
      (item) => item.sendId === unresolved && item.status === ReservationStatus.Held,
    );
  let blocker: string | undefined;
  if (denial) {
    blocker = denialMessage(denial);
  } else if (unresolvedAtCeiling) {
    blocker = exhaustedReason(budget);
  }
  if (blocker) {
    return report(state, budget, blocker, reason);
  }
  report(state, budget, undefined, reason);
  throw new Error(reason);
}

/** Publishes only from the committed terminal task result, without any completed effect replay. */
export async function terminalReport(
  harness: Harness,
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  outcome: TaskOutcome<Acceptance | null>,
  context: Context,
) {
  if (outcome.status !== TaskOutcomeStatus.Completed) {
    return failedReport(harness, state, budget, outcome, context);
  }
  if (state.status === RunStatus.Accepted) {
    const expected = committedAcceptanceBinding(state);
    if (!outcome.result || artifactDigest(outcome.result) !== artifactDigest(expected)) {
      throw new Error("Native terminal acceptance binding changed");
    }
    return report(state, budget, undefined, undefined, outcome.result);
  }
  if (
    outcome.result !== null ||
    (state.status !== RunStatus.Unverified && state.status !== RunStatus.BudgetBlocked)
  ) {
    throw new Error("Native terminal outcome conflicts with workflow state");
  }
  const blocked =
    state.status === RunStatus.BudgetBlocked && budget.remaining === 0
      ? exhaustedReason(budget)
      : undefined;
  return report(state, budget, blocked);
}
