import { checksPass } from "./assess.js";
import type { Attempt } from "./attempt.js";
import { type AcceptedPlan, artifactDigest, requireBinding } from "./bindings.js";
import type { NamedCheck } from "./check.js";
import { requirePilotReceipt } from "./pilot-admission.js";
import { type ReviewDecision, ReviewGate } from "./review.js";
import { Role } from "./roles.js";
import type { RunState } from "./workflow-state.js";

/** Revalidates the actual reviewer response and precise check snapshot given to that fresh session. */
export function verifyReview(
  state: RunState,
  attempt: Attempt,
  plan: AcceptedPlan,
  checks: readonly NamedCheck[],
  decision: (typeof ReviewDecision)[keyof typeof ReviewDecision],
) {
  const review = attempt.review;
  const { admission } = state;
  const snapshot = attempt.checks.filter((receipt) =>
    checks.some((check) => check.name === receipt.name),
  );
  if (
    !review?.result ||
    review.error ||
    !checksPass({ ...attempt, checks: snapshot }, checks) ||
    artifactDigest(review.checks) !== artifactDigest(snapshot) ||
    review.receipt.role !== Role.Reviewer ||
    review.receipt.initialMessages !== 0 ||
    review.receipt.tools.join() !== "read" ||
    review.receipt.worker.writeScope.length > 0 ||
    review.receipt.worker.root !== attempt.root ||
    artifactDigest(review.receipt.worker.protectedPaths) !==
      artifactDigest(admission.protectedPaths) ||
    review.receipt.invocationId !== review.binding.invocationId ||
    !review.receipt.toolEvents.some((event) => event.name === "read" && !event.error)
  ) {
    throw new Error("Missing or stale independent Review receipt");
  }
  if (admission.pilot) {
    requirePilotReceipt(review.receipt, admission.pilot);
  }
  const expected = {
    runId: admission.runId,
    requirementsDigest: admission.requirementsDigest,
    invocationId: review.receipt.invocationId,
    planInvocationId: plan.binding.invocationId,
    planDigest: plan.digest,
    candidateInvocationId: attempt.candidate.binding.invocationId,
    candidateDigest: attempt.candidate.digest,
    checkDigest: artifactDigest(snapshot),
  };
  requireBinding(review.binding, expected, "Acceptance Review");
  const reparsed = new ReviewGate().accept(
    review.receipt.response,
    review.binding,
    plan.scenarios,
  ).result;
  if (
    reparsed.decision !== decision ||
    artifactDigest(reparsed) !== artifactDigest(review.result)
  ) {
    throw new Error("Acceptance Review result changed");
  }
  return review.result;
}
