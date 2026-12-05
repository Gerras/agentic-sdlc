import type { EffectiveScenario } from "../controller/intake/scenarios.js";
import { DeliveryNode, DeliveryOutcome } from "../controller/workflow/delivery-contracts.js";
import { fixtureBlankScenarioId, fixtureZeroScenarioId } from "./fixture-implementer.js";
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
  repaired: boolean;
  scenarios: readonly Readonly<EffectiveScenario>[];
}>;

/** Describes the specific scenario failure the fixture reviewer found in the sealed edit. */
export type ReviewFinding = Readonly<{
  outcome: typeof DeliveryOutcome.ChangesRequested;
  scenarioId: string;
  candidateDigest: string;
  observation: string;
}>;

export const reviewedExportScenarios = [fixtureZeroScenarioId, fixtureBlankScenarioId] as const;

/** Attests that the independent reviewer observed the repaired candidate satisfy both scenarios. */
export type ReviewApproval = Readonly<{
  outcome: typeof DeliveryOutcome.Approved;
  candidateDigest: string;
  scenarioIds: typeof reviewedExportScenarios;
}>;

/** A fixture assessment that approves, supplies a finding, or holds an unrecognized candidate. */
type ReviewOutput =
  | ReviewFinding
  | ReviewApproval
  | Readonly<{ outcome: typeof DeliveryOutcome.Blocked }>;

/** Runs a fresh review against controller-provided read-only inputs. */
export type ReviewRoleAdapter = RoleAdapter<ReviewInput>;

/** Associates the sealed review inputs with the current worker generation. */
type ReviewRoleInvocation = Omit<RoleAttemptIdentity, "stage" | "role"> &
  Readonly<{ review: ReviewInput }>;

const reviewerRole = "reviewer";
const reviewObservationLimitBytes = 4096;

/** Validates approval of the repaired candidate and both scenarios from the sealed input. */
export function readReviewApproval(value: unknown, input: ReviewInput): ReviewApproval | undefined {
  if (
    !input.repaired ||
    !isRoleRecord(value) ||
    !hasRoleFields(value, ["outcome", "candidateDigest", "scenarioIds"]) ||
    value.outcome !== DeliveryOutcome.Approved ||
    value.candidateDigest !== input.candidateDigest ||
    !Array.isArray(value.scenarioIds) ||
    value.scenarioIds.length !== reviewedExportScenarios.length
  ) {
    return undefined;
  }
  const ids: readonly unknown[] = value.scenarioIds;
  if (
    reviewedExportScenarios.some(
      (id, index) => id !== ids[index] || !input.scenarios.some((scenario) => scenario.id === id),
    )
  ) {
    return undefined;
  }
  return Object.freeze({
    outcome: DeliveryOutcome.Approved,
    candidateDigest: input.candidateDigest,
    scenarioIds: reviewedExportScenarios,
  });
}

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
  /** Validates the reviewer reply for the requested candidate and scenarios. */
  readOutput(value, input) {
    if (
      isRoleRecord(value) &&
      value.outcome === DeliveryOutcome.Blocked &&
      hasRoleFields(value, ["outcome"])
    ) {
      return Object.freeze({ outcome: DeliveryOutcome.Blocked });
    }
    return readReviewApproval(value, input) ?? readReviewFinding(value, input);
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
