import { artifactDigest, type Invocation, requireBinding, roleObject } from "./bindings.js";

/** Identifies the exact Plan, candidate producer and check evidence a reviewer receives. */
export interface ReviewBinding extends Invocation {
  taskId?: string;
  planInvocationId: string;
  planDigest: string;
  candidateInvocationId: string;
  candidateDigest: string;
  checkDigest: string;
}

export const ReviewDecision = {
  Approved: "approved",
  ChangesRequested: "changes_requested",
} as const;

/** A finding cites the authoritative scenario and reviewed candidate, with a concrete observation. */
export interface Finding {
  scenarioId: string;
  candidateDigest: string;
  observation: string;
}

/** The validated native role decision retains the actual provenance and digest of its evidence. */
export type ReviewResult =
  | { binding: ReviewBinding; decision: typeof ReviewDecision.Approved; digest: string }
  | {
      binding: ReviewBinding;
      decision: typeof ReviewDecision.ChangesRequested;
      finding: Finding;
      digest: string;
    };

/** Validates review output against the active invocation, candidate and required scenario set. */
export function parseReview(
  response: string | undefined,
  expected: ReviewBinding,
  scenarios: readonly string[],
): ReviewResult {
  const result = roleObject(response, "Review");
  requireBinding(result.binding, expected, "Review");
  if (result.decision === ReviewDecision.Approved && !Object.hasOwn(result, "finding")) {
    const decision = { binding: expected, decision: ReviewDecision.Approved };
    return { ...decision, digest: artifactDigest(decision) };
  }
  if (result.decision !== ReviewDecision.ChangesRequested) {
    throw new Error("Invalid Review decision");
  }
  const raw = result.finding;
  if (
    !raw ||
    typeof raw !== "object" ||
    !("scenarioId" in raw) ||
    typeof raw.scenarioId !== "string" ||
    !scenarios.includes(raw.scenarioId) ||
    !("candidateDigest" in raw) ||
    raw.candidateDigest !== expected.candidateDigest ||
    !("observation" in raw) ||
    typeof raw.observation !== "string" ||
    !raw.observation.trim()
  ) {
    throw new Error("Missing or incompatible Review finding");
  }
  const finding = {
    scenarioId: raw.scenarioId,
    candidateDigest: raw.candidateDigest,
    observation: raw.observation,
  };
  const decision = { binding: expected, decision: ReviewDecision.ChangesRequested, finding };
  return { ...decision, digest: artifactDigest(decision) };
}
