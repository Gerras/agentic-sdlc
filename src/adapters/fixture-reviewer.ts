import { DeliveryOutcome } from "../controller/workflow/delivery-contracts.js";
import { fixtureBlankScenarioId, fixtureExportCandidate } from "./fixture-implementer.js";
import type { ReviewRoleAdapter } from "./review-role.js";
import { RoleOutcomeKind } from "./role-adapter.js";

/** Creates an independent reviewer that inspects the known export edit without executing it. */
export function createFixtureReviewer(): ReviewRoleAdapter {
  return {
    /** Reports the missing-value defect only when it is present in the sealed fixture edit. */
    invoke({ scope: _scope, input, ...identity }, signal) {
      if (signal.aborted) {
        return Promise.resolve({ ...identity, kind: RoleOutcomeKind.Interrupted });
      }
      const scenario = input.scenarios.find(({ id }) => id === fixtureBlankScenarioId);
      if (input.candidate.contents !== fixtureExportCandidate || scenario === undefined) {
        throw new Error("Cannot assess the missing-value scenario for this fixture candidate");
      }
      return Promise.resolve({
        ...identity,
        kind: RoleOutcomeKind.Succeeded,
        output: {
          outcome: DeliveryOutcome.ChangesRequested,
          scenarioId: scenario.id,
          candidateDigest: input.candidateDigest,
          observation: `${input.candidate.path} returns String(quantity ?? 0), so a missing quantity renders as "0" instead of a blank cell.`,
        },
      });
    },
  };
}
