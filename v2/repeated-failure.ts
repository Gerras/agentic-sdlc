import { requireIndependentEvidence, verifyProducer } from "./acceptance.js";
import { verifyReview } from "./acceptance-review.js";
import type { Attempt } from "./attempt.js";
import type { AcceptedPlan } from "./bindings.js";
import { RepairCauseKind } from "./repair-cause.js";
import { ReviewDecision } from "./review.js";
import type { RunState } from "./workflow-state.js";

/** Identifies the unresolved scenario without copying private review prose. */
export type RepeatedFailure = { kind: typeof RepairCauseKind.Review; scenarioId: string };

/** Compares the fresh rejection of B with the verified Review that charged Repair on A. */
export function repeatedFailure(
  state: RunState,
  first: Attempt,
  repaired: Attempt,
  plan: AcceptedPlan,
): RepeatedFailure | undefined {
  const a = first.review?.result;
  if (
    a?.decision !== ReviewDecision.ChangesRequested ||
    repaired.review?.result?.decision !== ReviewDecision.ChangesRequested
  ) {
    return undefined;
  }
  verifyProducer(state, repaired, plan, state.executions.at(-1), first);
  requireIndependentEvidence(state);
  const b = verifyReview(
    state,
    repaired,
    plan,
    state.admission.checks,
    ReviewDecision.ChangesRequested,
  );
  if (
    b.decision === ReviewDecision.ChangesRequested &&
    b.finding.scenarioId === a.finding.scenarioId
  ) {
    return { kind: RepairCauseKind.Review, scenarioId: b.finding.scenarioId };
  }
  return undefined;
}

/** Gives the private report and terminal a fixed, operator-safe explanation. */
export const repeatReason =
  "Review rejected the same scenario again. One repair spent. Developer: inspect both attempts in the private report.";
