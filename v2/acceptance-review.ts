import { relative, resolve } from "node:path";
import { checksPass } from "./assess.js";
import type { Attempt } from "./attempt.js";
import { type AcceptedPlan, artifactDigest, requireBinding } from "./bindings.js";
import type { NamedCheck } from "./check.js";
import type { RoleReceipt } from "./invoke.js";
import { requirePilotReceipt } from "./pilot-admission.js";
import { parseReview, type ReviewDecision } from "./review.js";
import { Role } from "./roles.js";
import { roleScope } from "./split-scope.js";
import { within } from "./worker-contract.js";
import type { RunState } from "./workflow-state.js";

/** Rejects reused role sessions or invocation identities across both candidates and all checks. */
export function requireIndependentEvidence(state: RunState) {
  const attempts = state.prerequisite ? [state.prerequisite, ...state.attempts] : state.attempts;
  const roles = [
    ...(state.architecture ? [state.architecture.receipt] : []),
    ...(state.replan?.previousPlan ? [state.replan.previousPlan.receipt] : []),
    state.plan?.receipt,
    ...attempts.flatMap((attempt) => [
      attempt.implementation,
      ...(attempt.review ? [attempt.review.receipt] : []),
      ...(attempt.feature ? [attempt.feature.receipt] : []),
    ]),
  ];
  const sessions = roles.map((role) => role?.sessionId);
  const invocations = [
    ...roles.map((role) => role?.invocationId),
    ...attempts.flatMap((attempt) => attempt.checks.map((check) => check.binding.invocationId)),
  ];
  if (
    sessions.some((id) => !id) ||
    new Set(sessions).size !== sessions.length ||
    new Set(invocations).size !== invocations.length
  ) {
    throw new Error("Acceptance reused a role session or invocation");
  }
}

/** Checks fresh read-only provenance and a successful read within the required source scope. */
export function requireSourceRead(
  receipt: RoleReceipt,
  role: Role,
  root: string,
  protectedPaths: readonly string[],
  affected: readonly string[],
) {
  const read = receipt.toolEvents.some((event) => {
    if (event.name !== "read" || event.error || !event.path) {
      return false;
    }
    const path = relative(root, resolve(root, event.path));
    return affected.some((grant) => within(path, grant));
  });
  if (
    !read ||
    !receipt.sessionId ||
    !receipt.invocationId ||
    receipt.role !== role ||
    receipt.initialMessages !== 0 ||
    receipt.tools.join() !== "read" ||
    receipt.worker.writeScope.length > 0 ||
    receipt.worker.root !== root ||
    artifactDigest(receipt.worker.protectedPaths) !== artifactDigest(protectedPaths)
  ) {
    const label = role === Role.Architect ? "Architecture" : role;
    throw new Error(`Missing independent ${label} read`);
  }
}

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
  const scope = roleScope(admission, plan, attempt.candidate.binding.taskId);
  const snapshot = attempt.checks.filter((receipt) =>
    checks.some((check) => check.name === receipt.name),
  );
  if (
    !review?.result ||
    review.error ||
    !checksPass({ ...attempt, checks: snapshot }, checks) ||
    artifactDigest(review.checks) !== artifactDigest(snapshot) ||
    review.receipt.invocationId !== review.binding.invocationId
  ) {
    throw new Error("Missing or stale independent Review receipt");
  }
  requireSourceRead(review.receipt, Role.Reviewer, attempt.root, admission.protectedPaths, ["."]);
  if (admission.pilot) {
    requirePilotReceipt(review.receipt, admission.pilot);
  }
  const expected = {
    runId: admission.runId,
    requirementsDigest: admission.requirementsDigest,
    invocationId: review.receipt.invocationId,
    ...(scope && { taskId: scope.task.id }),
    planInvocationId: plan.binding.invocationId,
    planDigest: plan.digest,
    candidateInvocationId: attempt.candidate.binding.invocationId,
    candidateDigest: attempt.candidate.digest,
    checkDigest: artifactDigest(snapshot),
  };
  requireBinding(review.binding, expected, "Acceptance Review");
  const scenarios = scope?.reviewScenarios ?? plan.scenarios;
  const reparsed = parseReview(review.receipt.response, review.binding, scenarios);
  if (
    reparsed.decision !== decision ||
    artifactDigest(reparsed) !== artifactDigest(review.result)
  ) {
    throw new Error("Acceptance Review result changed");
  }
  return review.result;
}
