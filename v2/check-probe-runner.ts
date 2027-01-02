import { artifactDigest } from "./bindings.js";
import { ObservationKind, type TestObservation } from "./check-observations.js";
import { type DraftProbe, requireProbe } from "./check-probe.js";

const comparison = "    equal(actual, literal(expected));";

/** Compiles reviewed literals into a fixed Node test. Only the isolated runner loads the module. */
export function probeProgram(probe: DraftProbe) {
  requireProbe(probe);
  const digest = artifactDigest(probe);
  const examples = probe.cases.map((entry, i) => ({
    ...entry,
    name: "regression " + digest + "/" + (i + 1),
  }));
  const lines = [
    'import { strictEqual } from "node:assert";',
    'import { test } from "node:test";',
    "const equal = strictEqual;",
    "const literal = value => value?.negativeZero === true ? -0 : value;",
    "const examples = " + JSON.stringify(examples) + ";",
    "const subject = await import(" + JSON.stringify("./" + probe.file) + ");",
    "const call = subject[" + JSON.stringify(probe.exportName) + "];",
    'if (typeof call !== "function") throw new Error("Missing function");',
    "for (const {name, args, expected} of examples) {",
    "  test(name, () => {",
    "    const actual = call(...args.map(literal));",
    '    if (actual !== null && typeof actual !== "boolean" && typeof actual !== "string" && !Number.isFinite(actual)) {',
    '      throw new Error("Expected a primitive result");',
    "    }",
    comparison,
    "  });",
    "}",
    "",
  ];
  return { text: lines.join("\n"), examples, line: lines.indexOf(comparison) + 1 };
}

/** A missing import, wrong return type or application assertion is never a demonstrated mismatch. */
export function observedProbe(
  probe: DraftProbe,
  digest: string | undefined,
  observations: TestObservation[] | null,
) {
  const { text, examples, line } = probeProgram(probe);
  if (artifactDigest(text) !== digest) {
    return false;
  }
  const completed = observations?.filter((event) => event.kind === ObservationKind.Test);
  return (
    completed?.length === examples.length &&
    completed.every(
      ({ name, passed, assertion }, i) =>
        name === examples[i]?.name &&
        (passed ||
          (assertion?.operator === "strictEqual" &&
            assertion.line === line &&
            assertion.column === comparison.indexOf("equal") + 1)),
    )
  );
}
