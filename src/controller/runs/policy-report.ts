import type { RunRecord } from "../../store/run-store.js";
import type { PolicyDecision } from "../policy/routing.js";
import { runPolicyStatus } from "./run-policy.js";

function decisionDetails(decision: PolicyDecision) {
  // Indent every line so Markdown renders paths and destinations as literal data.
  return JSON.stringify(decision, null, 2)
    .split("\n")
    .map((line) => `      ${line}`)
    .join("\n");
}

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
      details.push("Awaiting approval.");
    }
    if (task.approval) {
      details.push("Approved.");
    }
    if (task.awaitingOperation) {
      details.push("Supply the operation and destination to request approval.");
    }
    if (task.informational.length > 0) {
      details.push(`Informational reviews: ${task.informational.length}.`);
    }
    if (task.escalation) {
      details.push("Escalated for decision.");
    }
    lines.push(`- ${details.join(" ")}`);
    const decision = task.approvalRequest ?? task.approval;
    if (decision) {
      lines.push(decisionDetails(decision));
    }
  }
  return lines.join("\n\n");
}
