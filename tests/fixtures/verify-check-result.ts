import assert from "node:assert/strict";
import { QualificationError } from "../../src/runner/docker-check-command.js";
import type { FixtureCheckStaging } from "../../src/runner/docker-check-staging.js";
import type { FixtureCheckTarget } from "../../src/runner/fixture-check.js";
import { correctedExportReturn } from "./intake-export.js";

/** Stands in for Docker while validating that the controller passes the accepted source. */
export function runFixtureCheck(
  target: FixtureCheckTarget,
  staging: FixtureCheckStaging,
  source: string,
) {
  assert.match(staging.key, /^[a-f0-9]{64}$/u);
  assert.ok(
    source.includes("return String(quantity ?? 0);") || source.includes(correctedExportReturn),
  );
  if (target.context === "fixture-unavailable") {
    throw new QualificationError("Fixture Docker profile is unavailable");
  }
  return Promise.resolve(target.context === "fixture-pass");
}
