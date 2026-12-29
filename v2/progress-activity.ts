import type { TaskGraphNode } from "@earendil-works/pi-durable";
import { DeliveryTaskKind, RepairTaskKind, TaskStatus } from "./durable-contract.js";
import { safeLabel } from "./progress-view.js";
import { ActivityKind, type RoleActivity } from "./role-activity.js";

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
