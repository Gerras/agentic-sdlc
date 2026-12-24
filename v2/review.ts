import { artifactDigest, type Invocation, requireBinding, roleObject } from "./bindings.js";

/** Identifies the exact Plan, candidate producer and check evidence a reviewer receives. */
export interface ReviewBinding extends Invocation {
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

export const ReviewTransition = {
  Approved: "approved",
  Repair: "repair",
  Exhausted: "exhausted",
  Duplicate: "duplicate",
} as const;

/** A review rejection can charge the repair allowance only for its first accepted result. */
export type ReviewAdmission =
  | {
      kind: typeof ReviewTransition.Repair;
      result: Extract<ReviewResult, { decision: typeof ReviewDecision.ChangesRequested }>;
    }
  | {
      kind:
        | typeof ReviewTransition.Approved
        | typeof ReviewTransition.Exhausted
        | typeof ReviewTransition.Duplicate;
      result: ReviewResult;
    };

/** Validates review output against the active invocation, candidate and required scenario set. */
function parseReview(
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

/** Owns the one-run Review transition and exactly one repair allowance, without durable state. */
export class ReviewGate {
  private readonly accepted = new Map<string, ReviewResult>();

  /** Starts a fresh Review gate with its caller's committed Repair allowance. */
  constructor(private repairCharged = false) {}

  /** Accepts a current result once; identical repeats have no successor and conflicting repeats fail. */
  accept(
    response: string | undefined,
    expected: ReviewBinding,
    scenarios: readonly string[],
  ): ReviewAdmission {
    const result = parseReview(response, expected, scenarios);
    const prior = this.accepted.get(expected.invocationId);
    if (prior) {
      if (prior.digest !== result.digest) {
        throw new Error("Conflicting Review result");
      }
      return { kind: ReviewTransition.Duplicate, result: prior };
    }
    this.accepted.set(expected.invocationId, result);
    if (result.decision === ReviewDecision.Approved) {
      return { kind: ReviewTransition.Approved, result };
    }
    if (this.repairCharged) {
      return { kind: ReviewTransition.Exhausted, result };
    }
    this.repairCharged = true;
    return { kind: ReviewTransition.Repair, result };
  }
}
