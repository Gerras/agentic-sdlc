import assert from "node:assert/strict";
import { QualificationError } from "../../src/runner/docker-check-command.js";
import type { FixtureCheckTarget } from "../../src/runner/fixture-check.js";

/** Stands in for Docker while validating that the controller passes the accepted source. */
export function runFixtureCheck(target: FixtureCheckTarget, attemptKey: string, source: string) {
  assert.match(attemptKey, /^[a-f0-9]{64}$/u);
  assert.match(source, /return String\(quantity \?\? 0\);/u);
  if (target.context === "fixture-unavailable") {
    throw new QualificationError("Fixture Docker profile is unavailable");
  }
  return Promise.resolve(target.context === "fixture-pass");
}
