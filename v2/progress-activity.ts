import type { TaskGraphNode } from "@earendil-works/pi-durable";
import { replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui";
import { DeliveryTaskKind, RepairTaskKind, TaskStatus } from "./durable-contract.js";
import type { budgetSummary } from "./inference-budget.js";
import { PlanAction } from "./plan-choice.js";
import { ActivityKind, type RoleActivity } from "./role-activity.js";
import { DecisionKind, type RunState, RunStatus } from "./workflow-state.js";

const labelLimit = 160;
const labelScanLimit = labelLimit * 4;

/** Sanitizes a length-bounded line before display, masking absolute host paths before wrapping. */
export function safeLine(value: string) {
  const label = replaceControlCharacters(stripTerminalSequences(value))
    .replace(/\p{Cf}/gu, " ")
    .trim();
  if (/[A-Za-z]:[\\/]|\\\\|(?:^|[\s("'=])\/(?:\/|[^/\s])/u.test(label)) {
    return "[private label]";
  }
  return label;
}

/** Keeps progress labels compact without applying the label limit to planner prose. */
export function safeLabel(value: string) {
  return safeLine(value.slice(0, labelScanLimit)).slice(0, labelLimit);
}

/** Reports separate reserved, spent and observed quantities from the native budget document. */
export function budgetProgress(budget: ReturnType<typeof budgetSummary>) {
  return `Budget ${budget.settled} spent | ${budget.held} held | ${budget.remaining}/${budget.maximumSubmissions} left | ${budget.observedUsage.totalTokens} observed tokens`;
}

/** Describes the actual Plan decision separately from the model's validated output. */
export function planProgress(state: RunState) {
  if (!state.plan) {
    return "Plan pending";
  }
  if (state.admission.planningOnly) {
    return "Plan saved. Inspect the private report before delivery with --from-plan <run UUID>.";
  }
  if (!state.admission.awaitPlanApproval) {
    return "Plan accepted";
  }
  if (state.status === RunStatus.Cancelled || state.status === RunStatus.Cancelling) {
    return "Plan review stopped";
  }
  const decision = state.decisions.findLast((item) => item.kind === DecisionKind.Plan);
  if (decision?.action === PlanAction.Stop) {
    return "Plan declined by developer";
  }
  const split = state.plan.accepted.revision;
  if (split && decision?.action === PlanAction.Approve) {
    const child = safeLabel(split.child.id);
    return state.prerequisite
      ? `Prerequisite verified. Child ${child} uses its sealed patch.`
      : `Split approved. Child ${child} waits for ${safeLabel(split.prerequisite.id)}.`;
  }
  if (split) {
    return "Split proposal ready for inspection.";
  }
  if (decision?.action === PlanAction.Revise) {
    return "Plan revision requested";
  }
  return decision?.action === PlanAction.Approve
    ? "Plan approved by developer"
    : "Plan ready for review";
}

/** Describes the live application phase in operator terms, without reporting future work as complete. */
export function stageProgress(task: TaskGraphNode) {
  const phase = "phase" in task.state ? task.state.phase : "";
  const state = task.state.status;
  if (task.kind === DeliveryTaskKind) {
    const titles: Record<string, string> = {
      plan: "Plan",
      "plan-decision": "Developer decision on Plan",
      critical: "Developer decision on critical edit",
      implement: "Implement candidate A",
      "review-a": "Verify candidate A",
      "accept-a": "Complete candidate A verification",
      "review-b": "Verify candidate B",
      feature: "Independent feature assessment",
      exhaustion: "Developer decision on Review B",
      replan: "Propose revised Plan",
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
      const tool = ["find", "read", "edit", "write"].includes(activity.tool)
        ? activity.tool
        : "unavailable";
      return `Provisional ${role} tool ${tool}: started`;
    }
    case ActivityKind.ToolEnd: {
      const tool = ["find", "read", "edit", "write"].includes(activity.tool)
        ? activity.tool
        : "unavailable";
      return `Provisional ${role} tool ${tool}: ${activity.error ? "denied or failed" : "completed"}${!activity.error && activity.path ? ` ${safeLabel(activity.path)}` : ""}`;
    }
    case ActivityKind.RoleEnd:
      return `Role ${role} session ended`;
  }
}
