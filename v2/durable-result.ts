import { type Acceptance, acceptanceBinding, verifyDelivery } from "./acceptance.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { featureBinding } from "./feature.js";
import { requiresArchitecture } from "./risk.js";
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

/** Commits reviewed evidence with the independent higher-risk feature checkpoint. */
export function reviewedDelivery(state: RunState) {
  if (requiresArchitecture(state.admission.risk.level)) {
    const final = verifyDelivery(state);
    const binding = featureBinding(state.admission, final);
    return { status: TaskStatus.Running, checkpoint: { phase: "feature", binding } } as const;
  }
  return finished(state, acceptanceBinding(state));
}
