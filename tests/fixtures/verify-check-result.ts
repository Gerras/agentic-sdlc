import assert from "node:assert/strict";
import { QualificationError } from "../../src/runner/docker-check-command.js";
import type { FixtureCheckStaging } from "../../src/runner/docker-check-staging.js";
import type { FixtureCheck, FixtureCheckTarget } from "../../src/runner/fixture-check.js";
import { correctedExportReturn } from "./intake-export.js";

/** Stands in for Docker while validating that the controller passes the accepted source. */
export function runFixtureCheck(
  target: FixtureCheckTarget,
  staging: FixtureCheckStaging,
  source: string,
  check: FixtureCheck,
) {
  assert.match(staging.key, /^[a-f0-9]{64}$/u);
  assert.match(check.source, /formatQuantity\(0\), "0"/u);
  if (check.file === "export-zero-and-blank.test.mjs") {
    assert.equal(check.tests, 2);
    assert.match(check.source, /formatQuantity\(\), ""/u);
    assert.match(source, /return quantity === undefined \? "" : String\(quantity\);/u);
  } else {
    assert.equal(check.tests, 1);
    assert.ok(
      source.includes("return String(quantity ?? 0);") || source.includes(correctedExportReturn),
    );
  }
  if (target.context === "fixture-unavailable") {
    throw new QualificationError("Fixture Docker profile is unavailable");
  }
  return Promise.resolve(target.context === "fixture-pass");
}
