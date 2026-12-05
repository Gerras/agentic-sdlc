import { DeliveryOutcome } from "../controller/workflow/delivery-contracts.js";
import { fixtureBlankScenarioId } from "./fixture-implementer.js";
import type { ReviewRoleAdapter } from "./review-role.js";
import { RoleOutcomeKind } from "./role-adapter.js";

const missingValueFallback =
  /^export function formatQuantity\(quantity\?: number\): string \{\r?\n {2}return String\(quantity \?\? 0\);\r?\n\}\r?\n?$/u;

/** Creates a reviewer that recognizes the faulty return in the sealed export source. */
export function createFixtureReviewer(): ReviewRoleAdapter {
  return {
    /** Reports the missing-value defect only when it is present in the sealed fixture edit. */
    invoke({ scope: _scope, input, ...identity }, signal) {
      if (signal.aborted) {
        return Promise.resolve({ ...identity, kind: RoleOutcomeKind.Interrupted });
      }
      const scenario = input.scenarios.find(({ id }) => id === fixtureBlankScenarioId);
      if (scenario === undefined || !missingValueFallback.test(input.candidate.contents)) {
        return Promise.resolve({
          ...identity,
          kind: RoleOutcomeKind.Succeeded,
          output: { outcome: DeliveryOutcome.Blocked },
        });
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
