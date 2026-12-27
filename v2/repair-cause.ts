import type { TaskId } from "@earendil-works/pi-durable";
import { verifyReview } from "./acceptance-review.js";
import { checkOutcomes } from "./assess.js";
import { artifactDigest } from "./bindings.js";
import { CheckOutcome, CheckPhase } from "./check.js";
import { requireCurrentPlan } from "./delivery.js";
import { ReviewDecision } from "./review.js";
import { requireTraversalLimits, traversalBudget } from "./traversals.js";
import { type RunState, WriterExecutionStatus } from "./workflow-state.js";

export const RepairCauseKind = { Check: "check_failure", Review: "review_rejection" } as const;

/** Binds a Repair to the original current check set or independent Review decision. */
export interface RepairCause {
  kind: (typeof RepairCauseKind)[keyof typeof RepairCauseKind];
  digest: string;
}

/** Derives the only eligible cause from the exact A, Plan and admission, without charging Repair. */
export function deriveRepairCause(state: RunState): RepairCause | undefined {
  const { admission, activeCheck } = state;
  const first = state.attempts[0];
  if (!first || !state.plan || activeCheck?.binding.candidateDigest === first.candidate.digest) {
    return undefined;
  }
  const binding = first.candidate.binding;
  const plan = requireCurrentPlan(state);
  const writer = state.implementations.at(-1);
  if (
    binding.runId !== admission.runId ||
    binding.requirementsDigest !== admission.requirementsDigest ||
    binding.planDigest !== plan.digest ||
    binding.planInvocationId !== plan.binding.invocationId ||
    binding.invocationId !== first.implementation.invocationId ||
    writer?.status !== WriterExecutionStatus.Completed ||
    writer.invocationId !== binding.invocationId ||
    writer.root !== first.root
  ) {
    throw new Error("Repair cause does not match admitted candidate and Plan");
  }
  const checks = admission.checks.filter((check) => check.phase === CheckPhase.PreReview);
  if (first.checks.length !== checks.length) {
    return undefined;
  }
  if (first.review?.result?.decision === ReviewDecision.ChangesRequested) {
    const review = verifyReview(state, first, plan, checks, ReviewDecision.ChangesRequested);
    return { kind: RepairCauseKind.Review, digest: review.digest };
  }
  const outcomes = checkOutcomes(first, checks);
  if (
    !first.review &&
    outcomes?.includes(CheckOutcome.AssertionFailed) &&
    outcomes.every(
      (outcome) => outcome === CheckOutcome.AssertionFailed || outcome === CheckOutcome.Passed,
    )
  ) {
    return { kind: RepairCauseKind.Check, digest: artifactDigest(first.checks) };
  }
  return undefined;
}

/** Revalidates the charged cause before a decision, effect or acceptance can use it. */
export function requireRepairCause(state: RunState, owner?: TaskId<null>) {
  requireTraversalLimits(state.admission);
  const { repair } = traversalBudget(state);
  const first = state.attempts[0];
  const plan = state.plan?.accepted;
  const cause = deriveRepairCause(state);
  if (
    !first ||
    !plan ||
    !cause ||
    repair.used !== 1 ||
    !state.repairTask ||
    (owner !== undefined && state.repairTask !== owner) ||
    artifactDigest(state.repairCause ?? null) !== artifactDigest(cause)
  ) {
    throw new Error("Missing or stale Repair cause");
  }
  return { first, plan, cause };
}
