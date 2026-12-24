import type { Attempt } from "./attempt.js";
import { artifactDigest } from "./bindings.js";
import { git } from "./candidate.js";
import { CheckOutcome } from "./check.js";
import { ObservationKind } from "./check-observations.js";

/** Describes confirmed failed assertions without emitting their actual value, test name or logs. */
export function repairDiagnostics(attempt: Attempt, base: string) {
  return attempt.checks
    .filter((check) => check.outcome === CheckOutcome.AssertionFailed)
    .map((check) => {
      const source = git(attempt.root, "show", `${base}:${check.file}`);
      const tests = (check.observations ?? []).filter(
        (event) => event.kind === ObservationKind.Test,
      );
      const sourceLines = source.split("\n").length;
      const constraints = tests.flatMap((event, index) => {
        if (event.kind !== ObservationKind.Test || !event.assertion) {
          return [];
        }
        const pattern = event.assertion.expectedMatch;
        const { operator, line } = event.assertion;
        // Disclose only a bounded literal pattern from the committed protected check.
        const safePattern =
          pattern &&
          /^\/[A-Za-z0-9_\\.^$*+?()[\]{}| -]+\/[imsu]*$/u.test(pattern) &&
          source.includes(pattern);
        return [
          {
            testOrdinal: index + 1,
            ...(operator && { operator }),
            ...(line && line <= sourceLines && { checkLine: line }),
            ...(safePattern && { expectedMatch: pattern }),
          },
        ];
      });
      return {
        check: check.name,
        receiptDigest: artifactDigest(check),
        description: "The independent pre-review check observed a failed assertion.",
        assertions: constraints,
      };
    });
}
