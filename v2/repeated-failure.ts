import { requireIndependentEvidence, verifyProducer } from "./acceptance.js";
import { verifyReview } from "./acceptance-review.js";
import { checkOutcomes } from "./assess.js";
import { type Attempt, requireCandidate } from "./attempt.js";
import type { AcceptedPlan } from "./bindings.js";
import { CheckOutcome } from "./check.js";
import { ObservationKind } from "./check-observations.js";
import { RepairCauseKind } from "./repair-cause.js";
import { ReviewDecision } from "./review.js";
import type { RunState } from "./workflow-state.js";

/** Identifies the remaining failure without copying private test output or review prose. */
export type RepeatedFailure =
  | { kind: typeof RepairCauseKind.Review; scenarioId: string }
  | {
      kind: typeof RepairCauseKind.Check;
      check: string;
      testOrdinal: number;
      line: number;
      column: number;
      partial: boolean;
    };

/** Selects native assertion sites from a check set already verified against the admitted profile. */
function failedSites(attempt: Attempt) {
  return attempt.checks.flatMap((check) =>
    (check.observations ?? [])
      .filter((event) => event.kind === ObservationKind.Test)
      .flatMap((event, index) =>
        event.passed
          ? []
          : [{ check: check.name, testOrdinal: index + 1, test: event.name, ...event.assertion }],
      ),
  );
}

/** Compares B only with the charged A, after the owner has revalidated A's cause and B's checks. */
export function repeatedFailure(
  state: RunState,
  first: Attempt,
  repaired: Attempt,
  plan: AcceptedPlan,
): RepeatedFailure | undefined {
  const { checks } = state.admission;
  const outcomes = checkOutcomes(repaired, checks);
  if (
    !outcomes?.every(
      (item) => item === CheckOutcome.Passed || item === CheckOutcome.AssertionFailed,
    )
  ) {
    return undefined;
  }
  requireCandidate(first);
  requireCandidate(repaired);
  verifyProducer(state, repaired, plan, state.executions.at(-1), first);
  requireIndependentEvidence(state);

  const a = first.review?.result;
  if (
    a?.decision === ReviewDecision.ChangesRequested &&
    repaired.review?.result?.decision === ReviewDecision.ChangesRequested
  ) {
    const b = verifyReview(state, repaired, plan, checks, ReviewDecision.ChangesRequested);
    if (
      b.decision === ReviewDecision.ChangesRequested &&
      b.finding.scenarioId === a.finding.scenarioId
    ) {
      return { kind: RepairCauseKind.Review, scenarioId: b.finding.scenarioId };
    }
  }
  if (state.repairCause?.kind !== RepairCauseKind.Check) {
    return undefined;
  }
  const original = failedSites(first);
  const current = failedSites(repaired);
  if ([...original, ...current].some((site) => !site.line || !site.column || !site.operator)) {
    return undefined;
  }
  const repeated = original.filter((site) =>
    current.some(
      (other) =>
        other.check === site.check &&
        other.testOrdinal === site.testOrdinal &&
        other.test === site.test &&
        other.line === site.line &&
        other.column === site.column &&
        other.operator === site.operator,
    ),
  );
  const site = repeated[0];
  if (site?.line && site.column) {
    return {
      kind: RepairCauseKind.Check,
      check: site.check,
      testOrdinal: site.testOrdinal,
      line: site.line,
      column: site.column,
      partial: repeated.length < original.length,
    };
  }
  return undefined;
}

/** Gives both the private report and the terminal a fixed, operator-safe explanation. */
export function repeatReason(failure: RepeatedFailure) {
  let reason = "Review rejected the same scenario again.";
  if (failure.kind === RepairCauseKind.Check) {
    reason = failure.partial
      ? "Some original assertions failed again."
      : "The same assertion failed again.";
  }
  return `${reason} One repair spent. Developer: inspect both attempts in the private report.`;
}
