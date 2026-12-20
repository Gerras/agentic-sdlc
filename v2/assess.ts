import { type Attempt, requireCandidate } from "./attempt.js";
import { type AcceptedPlan, artifactDigest, requirePlan } from "./bindings.js";
import { type NamedCheck, runCheck } from "./check.js";
import { type DeliveryInputs, invocation, invokeRole } from "./invoke.js";
import type { ReviewAdmission, ReviewBinding, ReviewGate } from "./review.js";
import { Role } from "./roles.js";
/** Runs each specified check independently and binds its actual receipt to the current attempt. */
export function verifyChecks(
  inputs: DeliveryInputs,
  attempt: Attempt,
  required: readonly NamedCheck[],
) {
  for (const check of required) {
    requireCandidate(attempt);
    const binding = {
      ...invocation(inputs),
      planDigest: attempt.candidate.binding.planDigest,
      planInvocationId: attempt.candidate.binding.planInvocationId,
      candidateInvocationId: attempt.candidate.binding.invocationId,
      candidateDigest: attempt.candidate.digest,
    };
    const evidence = runCheck(attempt.root, attempt.candidate.digest, check, binding.invocationId);
    requireCandidate(attempt);
    attempt.checks.push({ ...evidence, binding });
  }
}

/** Requires each named check exactly once, with current candidate and Plan evidence. */
export function checksPass(attempt: Attempt, required: readonly NamedCheck[]) {
  return (
    attempt.checks.length === required.length &&
    required.every((check) => {
      const evidence = attempt.checks.filter((receipt) => receipt.name === check.name);
      const item = evidence[0];
      return (
        evidence.length === 1 &&
        item?.passed === true &&
        item.exitCode === 0 &&
        item.file === check.file &&
        item.expectedTests === check.tests &&
        item.digest === attempt.candidate.digest &&
        item.binding.candidateDigest === attempt.candidate.digest &&
        item.binding.candidateInvocationId === attempt.candidate.binding.invocationId &&
        item.binding.planDigest === attempt.candidate.binding.planDigest &&
        item.binding.planInvocationId === attempt.candidate.binding.planInvocationId &&
        item.phase === check.phase &&
        item.binding.requirementsDigest === attempt.candidate.binding.requirementsDigest &&
        item.binding.runId === attempt.candidate.binding.runId
      );
    })
  );
}

/** Gives a fresh read-only Pi reviewer an exact candidate and its current observed checks. */
export async function reviewCandidate(
  inputs: DeliveryInputs,
  attempt: Attempt,
  plan: AcceptedPlan,
  gate: ReviewGate,
): Promise<ReviewAdmission | undefined> {
  requireCandidate(attempt);
  requirePlan(plan, {
    runId: inputs.runId,
    requirementsDigest: inputs.requirementsDigest,
    taskId: inputs.task.id,
  });
  if (
    attempt.candidate.binding.planDigest !== plan.digest ||
    attempt.candidate.binding.planInvocationId !== plan.binding.invocationId
  ) {
    throw new Error("Review candidate belongs to another Plan");
  }
  const checks = [...attempt.checks];
  const binding: ReviewBinding = {
    ...invocation(inputs),
    planInvocationId: plan.binding.invocationId,
    planDigest: plan.digest,
    candidateInvocationId: attempt.candidate.binding.invocationId,
    candidateDigest: attempt.candidate.digest,
    checkDigest: artifactDigest(checks),
  };
  const request = {
    binding,
    task: inputs.task,
    requirements: inputs.requirements,
    artifacts: inputs.artifacts,
    plan,
    candidate: attempt.candidate,
    checks,
  };
  const receipt = await invokeRole(
    inputs,
    attempt.root,
    Role.Reviewer,
    [],
    binding.invocationId,
    `Independently review this actual candidate against the task requirements. Read relevant candidate files. Return JSON with the exact binding, decision (approved or changes_requested), and for changes_requested one finding with scenarioId, candidateDigest, and concrete observation.\n${JSON.stringify(request)}`,
  );
  requireCandidate(attempt);
  try {
    if (!receipt.toolEvents.some((event) => event.name === "read" && !event.error)) {
      throw new Error("Pi reviewer made no successful candidate read");
    }
    const accepted = gate.accept(receipt.response, binding, plan.scenarios);
    attempt.review = { binding, receipt, checks, result: accepted.result };
    return accepted;
  } catch (error) {
    attempt.review = {
      binding,
      receipt,
      checks,
      error: error instanceof Error ? error.message : String(error),
    };
    return undefined;
  }
}
