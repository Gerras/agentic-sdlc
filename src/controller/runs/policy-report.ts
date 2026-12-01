import type { RunRecord } from "../../store/run-store.js";
import { runPolicyStatus } from "./run-policy.js";

export function policyReport(run: RunRecord) {
  const status = runPolicyStatus(run);
  if (!status.policyPinned) {
    return "## Task routing\n\nThis run predates policy routing. Start a new run to request task grants.";
  }
  const lines = [
    "## Task routing",
    `Policy events: ${status.version}. Eligible tasks: ${status.eligibleTaskIds.join(", ") || "none"}.`,
  ];
  for (const task of status.tasks) {
    const details = [
      `**${task.id}** (${task.risk} risk). Required stages: ${task.stages.join(" → ")}.`,
      `Pending checks: ${task.pendingChecks.join(", ") || "none"}.`,
    ];
    if (task.approvalRequest) {
      details.push(
        `Awaiting approval for ${task.approvalRequest.action} at \`${task.approvalRequest.key}\`.`,
      );
    }
    if (task.approval) {
      details.push(`Approved ${task.approval.action} at \`${task.approval.key}\`.`);
    }
    if (task.informational.length > 0) {
      details.push(`Informational reviews: ${task.informational.length}.`);
    }
    if (task.escalation) {
      details.push("Escalated for decision.");
    }
    lines.push(`- ${details.join(" ")}`);
  }
  return lines.join("\n\n");
}
