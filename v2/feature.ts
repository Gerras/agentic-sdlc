import { requireSourceRead } from "./acceptance-review.js";
import type { Attempt } from "./attempt.js";
import { artifactDigest, requireBinding, roleObject } from "./bindings.js";
import { hostedApi } from "./hosted-provider.js";
import { type DeliveryInputs, invocation, invokeRole, type RoleReceipt } from "./invoke.js";
import { pilotChecks } from "./pilot-prompt.js";
import { Role } from "./roles.js";
import type { Admission } from "./workflow-state.js";

/** Pins the independent assessment to the verified candidate, all checks and the prior Review. */
export function featureBinding(
  inputs: Pick<Admission, "runId" | "requirementsDigest">,
  attempt: Attempt,
  id?: string,
) {
  const { candidate, checks, review } = attempt;
  if (!review?.result) {
    throw new Error("Missing Review for feature assessment");
  }
  return {
    ...invocation(inputs, id),
    candidateInvocationId: candidate.binding.invocationId,
    candidateDigest: candidate.digest,
    tree: candidate.tree,
    patchDigest: candidate.patchDigest,
    planDigest: candidate.binding.planDigest,
    checkDigest: artifactDigest(checks),
    reviewDigest: artifactDigest(review),
  };
}

/** The native checkpoint and independent role must name precisely the same reviewed inputs. */
export type FeatureBinding = ReturnType<typeof featureBinding>;

/** Rejects missing, duplicate, foreign or unsupported observations before any scenario can pass. */
function observations(
  inputs: Pick<Admission, "runId" | "requirementsDigest" | "task" | "protectedPaths">,
  attempt: Attempt,
  receipt: RoleReceipt,
) {
  requireSourceRead(
    receipt,
    Role.Feature,
    attempt.root,
    inputs.protectedPaths,
    attempt.candidate.paths,
  );
  const result = roleObject(receipt.response, "Feature");
  requireBinding(result.binding, featureBinding(inputs, attempt, receipt.invocationId), "Feature");
  const { scenarios } = result;
  if (
    Object.keys(result).length !== 2 ||
    !Array.isArray(scenarios) ||
    scenarios.length !== inputs.task.scenarios.length
  ) {
    throw new Error("Incomplete feature scenarios");
  }
  const remaining = new Set(inputs.task.scenarios);
  return scenarios.map((item: unknown) => {
    if (
      !item ||
      typeof item !== "object" ||
      Object.keys(item).length !== 3 ||
      !("scenarioId" in item) ||
      typeof item.scenarioId !== "string" ||
      !remaining.delete(item.scenarioId) ||
      !("passed" in item) ||
      typeof item.passed !== "boolean" ||
      !("observation" in item) ||
      typeof item.observation !== "string" ||
      !item.observation.trim()
    ) {
      throw new Error("Invalid feature observation");
    }
    return { scenarioId: item.scenarioId, passed: item.passed, observation: item.observation };
  });
}

/** Sends the actual diff and complete evidence, withholding previous role conclusions. */
export async function assessFeature(
  inputs: DeliveryInputs,
  attempt: Attempt,
  binding: FeatureBinding,
) {
  const request = {
    binding,
    task: inputs.task,
    requirements: inputs.requirements,
    candidate: attempt.candidate,
    checks: inputs.pi.model.api === hostedApi ? pilotChecks(attempt.checks) : attempt.checks,
  };
  const receipt = await invokeRole(
    inputs,
    attempt.root,
    Role.Feature,
    [],
    binding.invocationId,
    `Assess the integrated feature independently. Read the changed source and evaluate every mapped scenario against the actual behavior. Return JSON with exact binding and scenarios, one {scenarioId, passed, observation} per scenario. Use false for any unmet or unverified scenario.\n${JSON.stringify(request)}`,
  );
  try {
    return { binding, receipt, scenarios: observations(inputs, attempt, receipt) };
  } catch (error) {
    return { binding, receipt, error: String(error) };
  }
}

/** Rechecks native observations at acceptance instead of treating a green unit suite as coverage. */
export function requireFeature(inputs: Admission, attempt: Attempt) {
  const feature = attempt.feature;
  if (
    !feature?.scenarios ||
    feature.error ||
    artifactDigest(feature.binding) !==
      artifactDigest(featureBinding(inputs, attempt, feature.receipt.invocationId)) ||
    artifactDigest(observations(inputs, attempt, feature.receipt)) !==
      artifactDigest(feature.scenarios) ||
    !feature.scenarios.every((item) => item.passed)
  ) {
    throw new Error("Independent feature acceptance is required");
  }
}
