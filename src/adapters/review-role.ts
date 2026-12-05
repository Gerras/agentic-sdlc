import type { EffectiveScenario } from "../controller/intake/scenarios.js";
import { DeliveryNode, DeliveryOutcome } from "../controller/workflow/delivery-contracts.js";
import { fixtureBlankScenarioId } from "./fixture-implementer.js";
import type { ImplementEdit } from "./implement-role.js";
import {
  hasRoleFields,
  isRoleRecord,
  type RoleAdapter,
  type RoleAttemptIdentity,
  type RoleContract,
  runRoleAdapter,
} from "./role-adapter.js";

/** Supplies the reviewer with the sealed edit, scenarios and identities of its accepted inputs. */
export type ReviewInput = Readonly<{
  candidate: ImplementEdit;
  candidateDigest: string;
  requirementsDigest: string;
  planDigest: string;
  checkEvidenceDigest: string;
  scenarios: readonly Readonly<EffectiveScenario>[];
}>;

/** Describes the specific scenario failure the fixture reviewer found in the sealed edit. */
export type ReviewFinding = Readonly<{
  outcome: typeof DeliveryOutcome.ChangesRequested;
  scenarioId: string;
  candidateDigest: string;
  observation: string;
}>;

/** A fixture assessment that either supplies a finding or stops without an accepted result. */
type ReviewOutput = ReviewFinding | Readonly<{ outcome: typeof DeliveryOutcome.Blocked }>;

/** Runs a fresh review against controller-provided read-only inputs. */
export type ReviewRoleAdapter = RoleAdapter<ReviewInput>;

/** Associates the sealed review inputs with the current worker generation. */
type ReviewRoleInvocation = Omit<RoleAttemptIdentity, "stage" | "role"> &
  Readonly<{ review: ReviewInput }>;

const reviewerRole = "reviewer";
const reviewObservationLimitBytes = 4096;

/** Checks that a response names the sealed candidate and the fixture's missing-value scenario. */
export function readReviewFinding(value: unknown, input: ReviewInput): ReviewFinding | undefined {
  if (
    !isRoleRecord(value) ||
    !hasRoleFields(value, ["outcome", "scenarioId", "candidateDigest", "observation"]) ||
    value.outcome !== DeliveryOutcome.ChangesRequested ||
    value.scenarioId !== fixtureBlankScenarioId ||
    value.candidateDigest !== input.candidateDigest ||
    !input.scenarios.some(({ id }) => id === value.scenarioId) ||
    typeof value.observation !== "string" ||
    value.observation.trim().length === 0 ||
    Buffer.byteLength(value.observation) > reviewObservationLimitBytes
  ) {
    return undefined;
  }
  return Object.freeze({
    outcome: DeliveryOutcome.ChangesRequested,
    scenarioId: value.scenarioId,
    candidateDigest: input.candidateDigest,
    observation: value.observation,
  });
}

const reviewContract: RoleContract<ReviewInput, ReviewOutput> = {
  /** Copies the review context before handing it to the adapter. */
  prepareInput(input) {
    return Object.freeze({
      ...input,
      candidate: Object.freeze({ ...input.candidate }),
      scenarios: Object.freeze(input.scenarios.map((scenario) => Object.freeze({ ...scenario }))),
    });
  },
  /** Validates either a findings payload or the fixture's explicit blocked outcome. */
  readOutput(value, input) {
    if (
      isRoleRecord(value) &&
      value.outcome === DeliveryOutcome.Blocked &&
      hasRoleFields(value, ["outcome"])
    ) {
      return Object.freeze({ outcome: DeliveryOutcome.Blocked });
    }
    return readReviewFinding(value, input);
  },
};

/** Invokes the reviewer without tools and validates its reply under the current attempt identity. */
export function runReviewRoleAdapter(
  adapter: ReviewRoleAdapter,
  { review, ...identity }: ReviewRoleInvocation,
  signal?: AbortSignal,
) {
  return runRoleAdapter(
    adapter,
    {
      ...identity,
      stage: DeliveryNode.Review,
      role: reviewerRole,
      scope: { allowedTools: [], writePaths: [] },
      input: review,
    },
    reviewContract,
    signal,
  );
}
