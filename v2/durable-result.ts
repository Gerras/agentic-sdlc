import { RiskLevel } from "../src/controller/policy/contracts.js";
import { type Acceptance, acceptanceBinding, verifyDelivery } from "./acceptance.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { type RunState, RunStatus } from "./workflow-state.js";

/** Updates the disposition for the same native commit as the task outcome. */
export function finished(state: RunState, acceptance: Acceptance | null, reason?: string) {
  state.status = acceptance ? RunStatus.Accepted : RunStatus.Unverified;
  if (reason) {
    state.reason = reason;
  }
  return {
    status: TaskStatus.Terminal,
    outcome: { status: TaskOutcomeStatus.Completed, result: acceptance },
  } as const;
}

/** Keeps a reviewed high-risk candidate unverified until its independent feature gate is available. */
export function reviewedDelivery(state: RunState) {
  if (state.admission.risk.level === RiskLevel.High) {
    verifyDelivery(state);
    return finished(state, null, "Independent feature acceptance is required");
  }
  return finished(state, acceptanceBinding(state));
}
