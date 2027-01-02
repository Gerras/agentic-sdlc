import { type Attempt, requireCandidate } from "./attempt.js";
import { type AcceptedPlan, artifactDigest, requirePlan } from "./bindings.js";
import { CheckOutcome, checkResult, type NamedCheck } from "./check.js";
import { checkImage, checkProfile } from "./check-container.js";
import { hostedApi } from "./hosted-provider.js";
import { type DeliveryInputs, invocation, invokeRole } from "./invoke.js";
import { pilotChecks } from "./pilot-prompt.js";
import { parseReview, type ReviewBinding } from "./review.js";
import { Role } from "./roles.js";
import { roleScope } from "./split-scope.js";
/** Revalidates every required receipt and derives its outcome from the actual runner observations. */
export function checkOutcomes(attempt: Attempt, required: readonly NamedCheck[]) {
  if (attempt.checks.length !== required.length) {
    return undefined;
  }
  const invocations = attempt.checks.map((item) => item.binding.invocationId);
  if (
    invocations.some((id) => typeof id !== "string" || !id) ||
    new Set(invocations).size !== invocations.length
  ) {
    return undefined;
  }
  const outcomes = required.map((check) => {
    const evidence = attempt.checks.filter((receipt) => receipt.name === check.name);
    const item = evidence[0];
    if (!item) {
      return undefined;
    }
    const observed = checkResult(attempt.candidate.digest, check, {
      stdout: item.stdout,
      stderr: item.stderr,
      status: item.exitCode,
    });
    const { imageId, ...profile } = item.profile;
    const current =
      evidence.length === 1 &&
      item.passed === observed.passed &&
      item.outcome === observed.outcome &&
      artifactDigest(observed.observations) === artifactDigest(item.observations ?? null) &&
      item.file === check.file &&
      item.expectedTests === check.tests &&
      item.digest === attempt.candidate.digest &&
      item.binding.candidateDigest === attempt.candidate.digest &&
      item.binding.candidateInvocationId === attempt.candidate.binding.invocationId &&
      item.binding.taskId === attempt.candidate.binding.taskId &&
      item.binding.planDigest === attempt.candidate.binding.planDigest &&
      item.binding.planInvocationId === attempt.candidate.binding.planInvocationId &&
      item.phase === check.phase &&
      item.image === checkImage &&
      /^sha256:[a-f0-9]{64}$/u.test(imageId) &&
      imageId === item.launch.imageId &&
      artifactDigest(profile) === artifactDigest(checkProfile) &&
      /^[a-f0-9]{64}$/u.test(item.container) &&
      item.container === item.launch.container &&
      artifactDigest(item.launch.profile) === artifactDigest(checkProfile) &&
      artifactDigest(item.launch.binding) === artifactDigest(item.binding) &&
      artifactDigest(item.launch.check) === artifactDigest(check) &&
      item.binding.requirementsDigest === attempt.candidate.binding.requirementsDigest &&
      item.binding.runId === attempt.candidate.binding.runId;
    return current ? observed.outcome : undefined;
  });
  return outcomes;
}

/** Requires each named check to pass on the current candidate and Plan. */
export function checksPass(attempt: Attempt, required: readonly NamedCheck[]) {
  return (
    checkOutcomes(attempt, required)?.every((outcome) => outcome === CheckOutcome.Passed) ?? false
  );
}

/** Records the fresh read-only review or its validation error on the candidate attempt. */
export async function reviewCandidate(
  inputs: DeliveryInputs,
  attempt: Attempt,
  plan: AcceptedPlan,
): Promise<void> {
  requireCandidate(attempt);
  requirePlan(plan, {
    runId: inputs.planSource?.runId ?? inputs.runId,
    requirementsDigest: inputs.requirementsDigest,
    taskId: inputs.task.id,
  });
  if (
    attempt.candidate.binding.planDigest !== plan.digest ||
    attempt.candidate.binding.planInvocationId !== plan.binding.invocationId
  ) {
    throw new Error("Review candidate belongs to another Plan");
  }
  const scope = roleScope(inputs, plan, attempt.candidate.binding.taskId);
  const checks = [...attempt.checks];
  const binding: ReviewBinding = {
    ...invocation(inputs),
    ...(scope && { taskId: scope.task.id }),
    planInvocationId: plan.binding.invocationId,
    planDigest: plan.digest,
    candidateInvocationId: attempt.candidate.binding.invocationId,
    candidateDigest: attempt.candidate.digest,
    checkDigest: artifactDigest(checks),
  };
  const request = {
    binding,
    task: scope?.task ?? inputs.task,
    requirements: scope?.reviewRequirements ?? inputs.requirements,
    ...(scope && {
      taskSteps: scope.steps,
      ...(scope.cumulative && { cumulativeTask: inputs.task }),
    }),
    artifacts: inputs.artifacts,
    plan,
    candidate: attempt.candidate,
    checks: inputs.pilot || inputs.pi.model.api === hostedApi ? pilotChecks(checks) : checks,
  };
  const guidance = inputs.pilot
    ? " Read v2/cli.ts once. Copy the binding object verbatim, compare exact diff and current observed check evidence, and return raw JSON only without Markdown fences. On approval omit finding entirely."
    : "";
  const receipt = await invokeRole(
    inputs,
    attempt.root,
    Role.Reviewer,
    [],
    binding.invocationId,
    `Independently review this actual candidate against the task requirements. Read relevant candidate files. Return JSON with the exact binding, decision (approved or changes_requested), and for changes_requested one finding with scenarioId, candidateDigest, and concrete observation.${guidance}\n${JSON.stringify(request)}`,
  );
  requireCandidate(attempt);
  try {
    if (!receipt.toolEvents.some((event) => event.name === "read" && !event.error)) {
      throw new Error("Pi reviewer made no successful candidate read");
    }
    const result = parseReview(receipt.response, binding, scope?.reviewScenarios ?? plan.scenarios);
    attempt.review = { binding, receipt, checks, result };
  } catch (error) {
    attempt.review = {
      binding,
      receipt,
      checks,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
