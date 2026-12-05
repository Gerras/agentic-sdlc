import { fixtureExportPath } from "../adapters/fixture-implementer.js";

export const fixtureCheckId = "unit";
export const fixtureCheckImage =
  "sha256:c9d0052aa914303f32f82ec87c38c1c01730affd227338ef0cb54c22d168e96a";
export const fixtureCheckEngine = "29.4.1 29.4.1 linux/amd64";

/** Defines the supervisor-owned script staged in Docker and its required number of passing tests. */
export type FixtureCheck = Readonly<{ file: string; source: string; tests: number }>;

const storedZeroCheck = `import assert from "node:assert/strict";
import { test } from "node:test";
import { formatQuantity } from "/candidate/${fixtureExportPath}";

test("renders a stored zero as a plain zero", () => {
  assert.equal(formatQuantity(0), "0");
});
`;

export const preReviewCheck: FixtureCheck = {
  file: "export-zero.test.mjs",
  source: storedZeroCheck,
  tests: 1,
};

export const repairedCandidateCheck: FixtureCheck = {
  file: "export-zero-and-blank.test.mjs",
  source: `${storedZeroCheck}
test("renders a missing quantity as blank", () => {
  assert.equal(formatQuantity(), "");
});
`,
  tests: 2,
};

/** Names the operator-selected Docker CLI and local context for the qualified check profile. */
export type FixtureCheckTarget = { readonly executable: string; readonly context: string };

/** Requires the TAP summary to report every expected test as passed. */
export function observedFixturePass(stdout: string, tests = preReviewCheck.tests): boolean {
  return [
    ["tests", tests],
    ["pass", tests],
    ["fail", 0],
    ["skipped", 0],
    ["cancelled", 0],
    ["todo", 0],
  ].every(([name, count]) => new RegExp(`^# ${name} ${count}$`, "mu").test(stdout));
}
