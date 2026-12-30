import { verifyProducer } from "./acceptance.js";
import { requireIndependentEvidence, verifyReview } from "./acceptance-review.js";
import { checkOutcomes } from "./assess.js";
import { type Attempt, type CheckEvidence, requireCandidate } from "./attempt.js";
import type { AcceptedPlan } from "./bindings.js";
import { CheckOutcome } from "./check.js";
import { ObservationKind } from "./check-observations.js";
import { RepairCauseKind } from "./repair-cause.js";
import { ReviewDecision } from "./review.js";
import { traversalBudget } from "./traversals.js";
import { DecisionKind, ExhaustionAction, type RunState, RunStatus } from "./workflow-state.js";

export const exhaustedReplanReason =
  "Review rejected B. Replan refused: run traversal limit spent. Developer: inspect both attempts.";
export const submissionReplanReason =
  "Review rejected B. Replan refused: inference submission limit spent. Developer: inspect both attempts.";
export const replanProposedReason =
  "Replan proposed. Developer: inspect the revised plan and both attempts. Candidate B remains unverified.";
export const replanInterruptedReason =
  "Replan ended without a proposal. Developer: inspect the private report and both attempts.";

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

/** Only these fields participate in matching failures between two verified check sets. */
type ObservedCheck = Pick<CheckEvidence, "name" | "observations">;

/** Selects native assertion sites from a check set already verified against the admitted profile. */
function failedSites(checks: readonly ObservedCheck[]) {
  return checks.flatMap((check) =>
    (check.observations ?? [])
      .filter((event) => event.kind === ObservationKind.Test)
      .flatMap((event, index) =>
        event.passed
          ? []
          : [{ check: check.name, testOrdinal: index + 1, test: event.name, ...event.assertion }],
      ),
  );
}

/** Validates B against the charged A and returns a safe stop reason for confirmed failures. */
export function recordRepairFailure(
  state: RunState,
  first: Attempt,
  repaired: Attempt,
  plan: AcceptedPlan,
) {
  const { checks } = state.admission;
  const outcomes = checkOutcomes(repaired, checks);
  if (
    !outcomes?.every(
      (item) => item === CheckOutcome.Passed || item === CheckOutcome.AssertionFailed,
    )
  ) {
    return;
  }
  requireCandidate(first);
  requireCandidate(repaired);
  verifyProducer(state, repaired, plan, state.executions.at(-1), first);
  requireIndependentEvidence(state);

  const a = first.review?.result;
  if (repaired.review?.result?.decision === ReviewDecision.ChangesRequested) {
    const b = verifyReview(state, repaired, plan, checks, ReviewDecision.ChangesRequested);
    if (
      a?.decision === ReviewDecision.ChangesRequested &&
      b.decision === ReviewDecision.ChangesRequested &&
      b.finding.scenarioId === a.finding.scenarioId
    ) {
      state.repeatedFailure = { kind: RepairCauseKind.Review, scenarioId: b.finding.scenarioId };
    }
    return reviewStopReason(state);
  }
  if (state.repairCause?.kind !== RepairCauseKind.Check) {
    return;
  }
  const failure = repeatedAssertion(first.checks, repaired.checks);
  if (failure) {
    state.repeatedFailure = failure;
    return repeatReason(failure);
  }
}

/** Compares already verified assertion sites without loading a run or reading candidate files. */
export function repeatedAssertion(
  first: readonly ObservedCheck[],
  repaired: readonly ObservedCheck[],
): RepeatedFailure | undefined {
  const original = failedSites(first);
  const current = failedSites(repaired);
  if ([...original, ...current].some((site) => !site.line || !site.column || !site.operator)) {
    return;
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
}

/** Describes a verified rejection without quoting the reviewer's private observation. */
function reviewStopReason(state: RunState) {
  if (state.replan?.proposal) {
    return replanProposedReason;
  }
  if (state.replan && !state.replan.previousPlan) {
    return replanInterruptedReason;
  }
  if (state.decisions.at(-1)?.action === ExhaustionAction.Replan) {
    return traversalBudget(state).run.remaining ? submissionReplanReason : exhaustedReplanReason;
  }
  return state.repeatedFailure
    ? repeatReason(state.repeatedFailure)
    : "Review rejected candidate B. One repair spent. Developer: inspect both attempts in the private report.";
}

/** Projects the committed B finding for handoff without storing a second copy of the evidence. */
export function reviewHandoff(state: RunState) {
  const review = state.attempts[1]?.review;
  const result = review?.result;
  if (
    (state.status !== RunStatus.Unverified && state.pending?.kind !== DecisionKind.Exhaustion) ||
    review?.error ||
    result?.decision !== ReviewDecision.ChangesRequested
  ) {
    return undefined;
  }
  return {
    responsible: "developer",
    scenarioId: result.finding.scenarioId,
    candidateDigest: result.finding.candidateDigest,
    remainingWork: state.replan?.proposal
      ? "Inspect the proposed Plan and decide how to resolve B's finding."
      : "Resolve B's finding, rerun the required checks and obtain fresh approval.",
    reason:
      state.pending?.kind === DecisionKind.Exhaustion
        ? "Review rejected B. One repair spent. Developer: inspect both attempts and decide."
        : reviewStopReason(state),
  };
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
