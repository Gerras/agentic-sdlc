import { fixtureExportPath } from "../adapters/fixture-implementer.js";

export const fixtureCheckId = "unit";
export const fixtureCheckFile = "export-zero.test.mjs";
export const fixtureCheckImage =
  "sha256:c9d0052aa914303f32f82ec87c38c1c01730affd227338ef0cb54c22d168e96a";
export const fixtureCheckEngine = "29.4.1 29.4.1 linux/amd64";

const requiredTestCount = 1;
export const fixtureCheckPass = {
  exitCode: 0,
  tests: requiredTestCount,
  passed: requiredTestCount,
  skipped: 0,
} as const;
// Candidate A deliberately leaves the separate missing-value scenario for independent review.
export const fixtureCheckSource = `import assert from "node:assert/strict";
import { test } from "node:test";
import { formatQuantity } from "/candidate/${fixtureExportPath}";

test("renders a stored zero as a plain zero", () => {
  assert.equal(formatQuantity(0), "0");
});
`;

/** Names the operator-selected Docker CLI and local context for the qualified check profile. */
export type FixtureCheckTarget = { readonly executable: string; readonly context: string };

/** Recognizes the complete Node TAP summary for the pinned, single-test check. */
export function observedFixturePass(stdout: string): boolean {
  return [
    ["tests", fixtureCheckPass.tests],
    ["pass", fixtureCheckPass.passed],
    ["fail", 0],
    ["skipped", fixtureCheckPass.skipped],
    ["cancelled", 0],
    ["todo", 0],
  ].every(([name, count]) => new RegExp(`^# ${name} ${count}$`, "mu").test(stdout));
}
