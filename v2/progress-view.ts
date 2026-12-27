import { basename } from "node:path";
import type { TaskGraphNode } from "@earendil-works/pi-durable";
import { replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui";
import { CheckOutcome } from "./check.js";
import { ObservationKind } from "./check-observations.js";
import { DeliveryTaskKind, RepairTaskKind, TaskStatus } from "./durable-contract.js";
import type { report } from "./durable-report.js";
import type { budgetSummary } from "./inference-budget.js";
import { RepairCauseKind } from "./repair-cause.js";
import { repeatReason } from "./repeated-failure.js";
import { ActivityKind, type RoleActivity } from "./role-activity.js";
import { DecisionKind, type RunState, RunStatus } from "./workflow-state.js";

const labelLimit = 160;
const labelScanLimit = labelLimit * 4;

/** Bounds a displayed label and neutralizes terminal escapes, controls and absolute host paths. */
export function safeLabel(value: string) {
  const label = replaceControlCharacters(stripTerminalSequences(value.slice(0, labelScanLimit)))
    .replace(/\p{Cf}/gu, " ")
    .trim();
  if (/[A-Za-z]:[\\/]|\\\\|(?:^|[\s("'=])\/(?:\/|[^/\s])/u.test(label)) {
    return "[private label]";
  }
  return label.slice(0, labelLimit);
}

/** Shows a compact candidate reference without interpreting model-provided text. */
function candidateReference(digest: string) {
  return /^[a-f0-9]{64}$/u.test(digest) ? digest.slice(0, 12) : "unavailable";
}

/** Shows the next action from the committed gate, leaving tokens and detailed findings private. */
function action(state: {
  status: RunState["status"];
  pending?: RunState["pending"];
  authPending?: RunState["authPending"];
  budgetBlocker?: string | undefined;
}) {
  if (state.status === RunStatus.Cancelled) {
    return "Developer: inspect the private report and decide how to handle unfinished work.";
  }
  if (state.status === RunStatus.Cancelling) {
    return "Cancellation requested. Resume only to finish native cancellation.";
  }
  if (state.budgetBlocker) {
    return "Developer: inspect the private report. No inference capacity remains.";
  }
  if (state.status === RunStatus.Paused) {
    return "Pause confirmed. Explicitly resume this run or cancel it.";
  }
  if (state.authPending) {
    return "Restore subscription, then explicitly resume the original run.";
  }
  if (state.pending) {
    const requested =
      state.pending.kind === DecisionKind.ApproveRepair
        ? "Repair approval"
        : "Interrupted Repair retry";
    return `${requested} pending. Inspect the private report and explicitly resume with its decision.`;
  }
  if (state.status === RunStatus.BudgetBlocked) {
    return "Inference allowance blocked. Inspect the private report.";
  }
  if (state.status === RunStatus.Unverified) {
    return "Candidate remains unverified. Inspect the private report.";
  }
  return undefined;
}

/** Projects the committed Run into trusted progress labels without raw role or check contents. */
export function runProgress(state: RunState) {
  const lines = [
    `Change ${safeLabel(state.admission.change)} | Task ${safeLabel(state.admission.task.id)}: ${safeLabel(state.admission.task.description)}`,
    state.plan ? "Plan accepted" : "Plan pending",
  ];
  if (state.plan) {
    lines.push(
      `Planned checks: ${safeLabel(state.plan.accepted.checks.join(", "))} | Write scope: ${safeLabel(state.plan.accepted.writeScope.join(", "))}`,
    );
  }
  for (const [index, attempt] of state.attempts.entries()) {
    const label = index === 0 ? "A" : "B";
    lines.push(`Candidate ${label} ${candidateReference(attempt.candidate.digest)} sealed`);
    for (const check of attempt.checks) {
      const summary = check.observations?.find(
        (item) => item.kind === ObservationKind.Summary && item.file === null,
      );
      const counts = summary?.kind === ObservationKind.Summary ? summary.counts : undefined;
      let resultLabel = check.passed ? "passed" : "failed";
      if (check.outcome === CheckOutcome.Inconclusive) {
        resultLabel = "inconclusive";
      }
      lines.push(
        `Check ${safeLabel(check.name)} on ${label}: ${resultLabel}${counts ? ` (${counts.passed}/${check.expectedTests} passed)` : ""}`,
      );
    }
    const review = attempt.review?.result;
    if (review) {
      lines.push(`Review ${label}: ${safeLabel(review.decision)}`);
    }
    if (review && "finding" in review) {
      const { finding } = review;
      const scenario = state.admission.requirements.find((item) => item.id === finding.scenarioId);
      const title = index === 0 ? "Review finding" : "Review B finding";
      lines.push(
        `${title}: ${safeLabel(scenario?.scenario ?? finding.scenarioId)} on candidate ${candidateReference(finding.candidateDigest)}. Detail in private report.`,
      );
    }
  }
  if (state.activeCheck) {
    const check = state.activeCheck;
    lines.push(
      `Check ${safeLabel(check.check.name)} on ${candidateReference(check.binding.candidateDigest)}: ${check.container ? "running" : "pending"}`,
    );
  }
  const first = state.attempts[0];
  if (state.repairCause?.kind === RepairCauseKind.Check && first) {
    const failed = first.checks.filter((check) => check.outcome === CheckOutcome.AssertionFailed);
    lines.push(
      `Repair cause: ${safeLabel(failed.map((check) => check.name).join(", "))} assertion failed on candidate ${candidateReference(first.candidate.digest)}. Detail in private report.`,
    );
  }
  for (const execution of state.executions) {
    lines.push(
      `Repair ${state.repairs} generation ${execution.generation}: ${safeLabel(execution.status)}`,
    );
  }
  if (state.repairs > 0 && state.executions.length === 0) {
    lines.push(`Repair ${state.repairs} scheduled`);
  }
  const next = action(state);
  if (next) {
    lines.push(next);
  }
  return lines;
}

/** Reports separate reserved, spent and observed quantities from the native budget document. */
export function budgetProgress(budget: ReturnType<typeof budgetSummary>) {
  return `Budget ${budget.settled} spent | ${budget.held} held | ${budget.remaining}/${budget.maximumSubmissions} left | ${budget.observedUsage.totalTokens} observed tokens`;
}

/** Describes the live application phase in operator terms, without reporting future work as complete. */
export function stageProgress(task: TaskGraphNode) {
  const phase = "phase" in task.state ? task.state.phase : "";
  const state = task.state.status;
  if (task.kind === DeliveryTaskKind) {
    const titles: Record<string, string> = {
      plan: "Plan",
      implement: "Implement candidate A",
      "review-a": "Verify candidate A",
      "accept-a": "Complete candidate A verification",
      "review-b": "Verify candidate B",
    };
    if (phase === "review-b" && state === TaskStatus.Waiting) {
      return "Stage: Waiting for Repair";
    }
    const title = titles[phase] ?? "Delivery";
    return `Stage: ${title} (${safeLabel(state)})`;
  }
  if (task.kind === RepairTaskKind) {
    const titles: Record<string, string> = {
      prepare: "Prepare Repair",
      decision: "Repair decision",
      effect: "Repair candidate B",
    };
    return `Stage: ${titles[phase] ?? "Repair"} (${safeLabel(state)})`;
  }
  return undefined;
}

/** Shows native role and file activity as provisional, never an acceptance claim. */
export function roleProgress(activity: RoleActivity) {
  const role = safeLabel(activity.role);
  switch (activity.kind) {
    case ActivityKind.Role:
      return `Role ${role} | ${safeLabel(activity.provider)}/${safeLabel(activity.model)} | effort ${safeLabel(activity.effort)}`;
    case ActivityKind.ToolStart: {
      const tool = ["read", "edit", "write"].includes(activity.tool)
        ? activity.tool
        : "unavailable";
      return `Provisional ${role} tool ${tool}: started`;
    }
    case ActivityKind.ToolEnd: {
      const tool = ["read", "edit", "write"].includes(activity.tool)
        ? activity.tool
        : "unavailable";
      return `Provisional ${role} tool ${tool}: ${activity.error ? "denied or failed" : "completed"}${!activity.error && activity.path ? ` ${safeLabel(activity.path)}` : ""}`;
    }
    case ActivityKind.RoleEnd:
      return `Role ${role} session ended`;
  }
}

/** Keeps reconciliation and outstanding work visible without exposing the private process identity. */
function remainingWork(value: ReturnType<typeof report>) {
  if (value.status === RunStatus.Accepted) {
    return "Developer review before integration";
  }
  const check = value.activeCheck ?? value.cancelledCheck;
  if (check) {
    return `Check ${safeLabel(check.check.name)} needs a fresh result`;
  }
  if (!value.plan) {
    return "Plan, implementation, checks and review";
  }
  if (value.attempts.length === 0) {
    return "Implementation, checks and review";
  }
  if (value.repairs > 0 && value.attempts.length === 1) {
    return "Repair, fresh checks and independent review";
  }
  return "Required checks and independent approval";
}

/** The compact safe final view for interactive stdout, sourced from the validated committed report. */
export function interactiveReport(value: ReturnType<typeof report>) {
  const candidate = value.attempts.at(-1)?.candidate;
  const repeat = value.repeatedFailure && repeatReason(value.repeatedFailure);
  const resumeHint = value.resumeRequired ? "Explicitly resume this run." : undefined;
  return {
    runId: value.runId,
    change: safeLabel(value.change),
    task: safeLabel(value.task),
    status: value.status,
    responsible: "developer",
    remainingWork: value.reviewHandoff?.remainingWork ?? remainingWork(value),
    candidateHistory: value.attempts.map(({ candidate }) => candidateReference(candidate.digest)),
    repairAttempts: value.executions.map(({ generation, status }) => ({ generation, status })),
    ...(value.status === RunStatus.Accepted ? { integration: "awaiting developer review" } : {}),
    budget: {
      maximum: value.budget.maximumSubmissions,
      settled: value.budget.settled,
      held: value.budget.held,
      remaining: value.budget.remaining,
      observedTokens: value.budget.observedUsage.totalTokens,
      observedInput: value.budget.observedUsage.input,
      observedOutput: value.budget.observedUsage.output,
    },
    ...(value.budgetBlocker ? { budgetBlocker: safeLabel(value.budgetBlocker) } : {}),
    candidateDigest: candidate?.digest,
    repairCause: value.repairCause,
    traversals: value.traversals,
    patchDigest: candidate?.patchDigest,
    report: `${value.runId}/report.json`,
    patch: value.patchPath ? `${value.runId}/${safeLabel(basename(value.patchPath))}` : undefined,
    nextAction: repeat ?? value.reviewHandoff?.reason ?? action(value) ?? resumeHint,
  };
}
