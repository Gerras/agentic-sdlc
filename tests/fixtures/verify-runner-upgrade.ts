import {
  preReviewCheck as installedCheck,
  repairedCandidateCheck as installedRepairCheck,
} from "../../src/runner/fixture-check.js";

export * from "../../src/runner/fixture-check.js";

export const fixtureCheckEngine = "29.9.0 29.9.0 linux/amd64";
export const fixtureCheckImage = `sha256:${"9".repeat(64)}`;
export const preReviewCheck = { ...installedCheck, source: "// Later check definition\n" };
export const repairedCandidateCheck = {
  ...installedRepairCheck,
  source: "// Later repaired check definition\n",
  tests: installedRepairCheck.tests + 1,
};
