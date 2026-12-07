import type { EffectiveScenario } from "../controller/intake/scenarios.js";
import type { ImplementRoleAdapter } from "./implement-role.js";
import { RoleOutcomeKind } from "./role-adapter.js";

export const fixtureExportPath = "src/export.ts";
export const fixtureExportBase =
  'export function formatQuantity(quantity?: number): string {\n  return "";\n}\n';
export const fixtureZeroScenarioId = "export#Format%20zero/Stored%20zero";
export const fixtureBlankScenarioId = "export#Write%20blank/Missing%20quantity";
const missingValueReturn = "return String(quantity ?? 0);";
const blankPreservingReturn = 'return quantity === undefined ? "" : String(quantity);';
export const fixtureExportCandidate = fixtureExportBase.replace('return "";', missingValueReturn);
export const fixtureExportRepair = fixtureExportCandidate.replace(
  missingValueReturn,
  blankPreservingReturn,
);

/** Identifies the sealed zero and missing-value requirements for the built-in export fixture. */
export function matchesExportFixture(scenarios: readonly Readonly<EffectiveScenario>[]): boolean {
  const zero = scenarios.find(({ id }) => id === fixtureZeroScenarioId);
  const blank = scenarios.find(({ id }) => id === fixtureBlankScenarioId);
  return (
    zero?.requirementText === "The export SHALL render stored zero as a plain zero." &&
    zero.text === "- **WHEN** a stored quantity is zero\n- **THEN** the export renders it as `0`" &&
    blank?.requirementText === "The export SHALL preserve missing values." &&
    blank.text ===
      "- **WHEN** the stored quantity is missing\n- **THEN** the export leaves the cell blank"
  );
}

/** Creates the in-memory implementer for the initial export change and its review-driven repair. */
export function createFixtureImplementer(): ImplementRoleAdapter {
  return {
    /** Proposes candidate A on entry and repairs the reviewed source when feedback is supplied. */
    invoke({ scope: _scope, input, ...identity }, signal) {
      if (signal.aborted) {
        return Promise.resolve({ ...identity, kind: RoleOutcomeKind.Interrupted });
      }

      const contents =
        input.feedback === undefined
          ? fixtureExportCandidate
          : input.source.replace(missingValueReturn, blankPreservingReturn);
      return Promise.resolve({
        ...identity,
        kind: RoleOutcomeKind.Succeeded,
        output: { path: fixtureExportPath, contents },
      });
    },
  };
}
