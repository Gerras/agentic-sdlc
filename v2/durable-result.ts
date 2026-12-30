import {
  type Acceptance,
  acceptanceBinding,
  committedAcceptanceBinding,
  verifyDelivery,
} from "./acceptance.js";
import { artifactDigest } from "./bindings.js";
import { plannedResult } from "./delivery.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { featureBinding } from "./feature.js";
import type { BudgetState } from "./inference-budget.js";
import { requiresArchitecture } from "./risk.js";
import { type RunState, RunStatus } from "./workflow-state.js";

/** A native terminal task can verify delivery, finish planning or stop without either result. */
export type DeliveryResult = Acceptance | ReturnType<typeof plannedResult> | null;

/** Rejects a mismatched terminal result before exposing either outcome to a caller. */
export function completedResult(state: RunState, budget: BudgetState, result: DeliveryResult) {
  if (state.status === RunStatus.Planned) {
    if (artifactDigest(result) !== artifactDigest(plannedResult(state, budget))) {
      throw new Error("Native saved Plan binding changed");
    }
    return;
  }
  if (state.status === RunStatus.Accepted) {
    if (
      !result ||
      !("candidateDigest" in result) ||
      artifactDigest(result) !== artifactDigest(committedAcceptanceBinding(state))
    ) {
      throw new Error("Native terminal acceptance binding changed");
    }
    return result;
  }
  if (
    result !== null ||
    (state.status !== RunStatus.Unverified && state.status !== RunStatus.BudgetBlocked)
  ) {
    throw new Error("Native terminal outcome conflicts with workflow state");
  }
}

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
