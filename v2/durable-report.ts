import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskOutcome } from "@earendil-works/pi-durable";
import type { Acceptance } from "./acceptance.js";
import { architectureApproved } from "./architecture.js";
import { editHandoff } from "./critical.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { completedResult, type DeliveryResult } from "./durable-result.js";
import { budgetSummary, ReservationStatus, type readBudget } from "./inference-budget.js";
import { denialMessage, recordedDenial, recordedUnresolvedSend } from "./inference-denial.js";
import { splitStatus } from "./plan-choice.js";
import { publishFile, publishPatches } from "./publication.js";
import { reviewHandoff } from "./repeated-failure.js";
import { riskSummary } from "./risk.js";
import { traversalBudget } from "./traversals.js";
import { DecisionKind, type RunState, RunStatus, WriterExecutionStatus } from "./workflow-state.js";

/** Provides a stable budget blocker while preserving an interrupted or parked workflow state. */
export function exhaustedReason(budget: Awaited<ReturnType<typeof readBudget>>) {
  return budget.held > 0
    ? "Unresolved inference send holds the remaining capacity"
    : "Inference submission budget exhausted";
}

/** Detects the held-call ceiling without suppressing native local acceptance or effect recovery. */
export function heldCeiling(
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  checkpoint: unknown,
) {
  const recoveringWriter =
    state.executions.at(-1)?.status === WriterExecutionStatus.Running ||
    state.implementations.at(-1)?.status === WriterExecutionStatus.Running;
  const localContinuation =
    checkpoint &&
    typeof checkpoint === "object" &&
    "phase" in checkpoint &&
    (checkpoint.phase === "accept-a" || checkpoint.phase === "replan");
  return (
    state.status === RunStatus.Running &&
    !localContinuation &&
    !recoveringWriter &&
    !state.activeCheck &&
    budget.remaining === 0 &&
    budget.held > 0
  );
}

/** Projects a stopped or parked native task's budget blocker without scheduling any recovery work. */
export function pendingBlocker(
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  checkpoint: unknown,
) {
  const blocked =
    heldCeiling(state, budget, checkpoint) ||
    (budget.remaining === 0 &&
      ((state.pending &&
        state.pending.kind !== DecisionKind.Exhaustion &&
        state.pending.kind !== DecisionKind.Plan) ||
        state.authPending ||
        state.status === RunStatus.BudgetBlocked));
  return blocked ? exhaustedReason(budget) : undefined;
}

/** Applies the same report disposition to committed history and publication. */
export function reportStatus(state: RunState, blocked?: string, failure?: string) {
  if (blocked && state.status === RunStatus.Running) {
    return RunStatus.BudgetBlocked;
  }
  if (failure) {
    return RunStatus.Unverified;
  }
  return state.status;
}
/** Builds the private report from committed evidence without writing any artifacts. */
export function describeReport(
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  blocked?: string,
  failure?: string,
  acceptance?: Acceptance,
  observing = false,
) {
  const approved = state.architecture ? architectureApproved(state) : undefined;
  const risk = riskSummary(state.escalation ?? state.admission.risk, approved);
  if (risk && !state.escalation && state.attempts.at(-1)?.feature && !acceptance) {
    risk.handoff = "Developer: inspect the independent feature assessment in the private report.";
  }
  if (risk && !state.escalation) {
    risk.handoff = editHandoff(state, risk.handoff);
  }
  if (
    !state.plan &&
    !approved &&
    !risk?.handoff &&
    !blocked &&
    !failure &&
    !state.authPending &&
    !observing &&
    state.status !== RunStatus.Paused &&
    state.status !== RunStatus.Cancelled
  ) {
    throw new Error("Delivery has no accepted Plan");
  }
  if (state.status === RunStatus.Accepted && !acceptance) {
    throw new Error("Missing native terminal acceptance binding");
  }
  const { admission } = state;
  const reportPath = join(admission.directory, "report.json");
  const status = reportStatus(state, blocked, failure);
  const output = {
    runId: admission.runId,
    requestKey: admission.requestKey,
    change: admission.change,
    task: admission.task.id,
    base: admission.base,
    requirementsDigest: admission.requirementsDigest,
    risk,
    ...(state.escalation ? { escalation: state.escalation } : {}),
    ...(admission.pilot ? { pilot: admission.pilot } : {}),
    status,
    acceptance,
    budget,
    ...(admission.draftSource && { draftSource: admission.draftSource }),
    ...(admission.planSource && {
      planSource: admission.planSource,
      inheritedBudget: budgetSummary({
        maximumSubmissions: budget.maximumSubmissions,
        reservations: budget.reservations.slice(0, admission.planSource.inheritedCount),
      }),
    }),
    budgetBlocker: blocked,
    fault: failure,
    ...(state.architecture ? { architecture: state.architecture } : {}),
    plan: state.plan,
    ...splitStatus(state),
    replan: state.replan,
    ...(state.prerequisite && { prerequisite: state.prerequisite }),
    attempts: state.attempts,
    activeCheck: state.activeCheck,
    cancelledCheck: state.cancelledCheck,
    repairs: state.repairs,
    traversals: traversalBudget(state),
    repairCause: state.repairCause,
    repeatedFailure: state.repeatedFailure,
    reviewHandoff: reviewHandoff(state),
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
  return observing ? { ...output, resumeRequired: true } : { ...output, resumeRequired: undefined };
}

/** Publishes derived patches and the report, keeping the observation hint local to this call. */
export function report(...args: Parameters<typeof describeReport>) {
  const result = describeReport(...args);
  const [state] = args;
  const { resumeRequired: _hint, ...published } = result;
  publishPatches(state);
  const bytes = Buffer.from(JSON.stringify(published, null, 2), "utf8");
  publishFile(state.admission.directory, result.reportPath, bytes);
  return result;
}

/** Reads the native failure and child denial without publishing or recovering any effects. */
async function failedEvidence(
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
  return { blocked: blocker, failure: reason, acceptance: undefined };
}

/** Validates the committed terminal outcome and classifies its report using only native reads. */
export async function terminalEvidence(
  harness: Harness,
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  outcome: TaskOutcome<DeliveryResult>,
  context: Context,
) {
  if (outcome.status === TaskOutcomeStatus.Aborted && state.status === RunStatus.Cancelled) {
    return { blocked: undefined, failure: undefined, acceptance: undefined };
  }
  if (outcome.status !== TaskOutcomeStatus.Completed) {
    return failedEvidence(harness, state, budget, outcome, context);
  }
  const acceptance = completedResult(state, budget, outcome.result);
  const blocked =
    state.status === RunStatus.BudgetBlocked && budget.remaining === 0
      ? exhaustedReason(budget)
      : undefined;
  return { blocked, failure: undefined, acceptance };
}

/** Publishes only from the committed terminal task result, without any completed effect replay. */
export async function terminalReport(
  harness: Harness,
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  outcome: TaskOutcome<DeliveryResult>,
  context: Context,
) {
  const { blocked, failure, acceptance } = await terminalEvidence(
    harness,
    state,
    budget,
    outcome,
    context,
  );
  const result = report(state, budget, blocked, failure, acceptance);
  if (failure && !blocked) {
    throw new Error(failure);
  }
  return result;
}
