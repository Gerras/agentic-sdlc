import { DeliveryOutcome } from "../controller/workflow/delivery-contracts.js";
import { fixtureBlankScenarioId } from "./fixture-implementer.js";
import { type ReviewRoleAdapter, reviewedExportScenarios } from "./review-role.js";
import { RoleOutcomeKind } from "./role-adapter.js";

const missingValueFallback =
  /^export function formatQuantity\(quantity\?: number\): string \{\r?\n {2}return String\(quantity \?\? 0\);\r?\n\}\r?\n?$/u;
const blankPreservingFormatter =
  /^export function formatQuantity\(quantity\?: number\): string \{\r?\n {2}return quantity === undefined \? "" : String\(quantity\);\r?\n\}\r?\n?$/u;

/** Creates a reviewer that assesses the sealed fixture source for the relevant export scenarios. */
export function createFixtureReviewer(): ReviewRoleAdapter {
  return {
    /** Recognizes the zero fallback and independently checks the repaired formatter's two branches. */
    invoke({ scope: _scope, input, ...identity }, signal) {
      if (signal.aborted) {
        return Promise.resolve({ ...identity, kind: RoleOutcomeKind.Interrupted });
      }
      if (input.repaired && blankPreservingFormatter.test(input.candidate.contents)) {
        return Promise.resolve({
          ...identity,
          kind: RoleOutcomeKind.Succeeded,
          output: {
            outcome: DeliveryOutcome.Approved,
            candidateDigest: input.candidateDigest,
            scenarioIds: reviewedExportScenarios,
          },
        });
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
