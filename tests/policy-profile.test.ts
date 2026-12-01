import assert from "node:assert/strict";
import { test } from "node:test";
import { readPolicyEvent } from "../src/controller/policy/events.js";
import {
  assessRisk,
  readRiskPolicy,
  readSealedRiskPolicy,
  stagesFor,
} from "../src/controller/policy/risk.js";

test("task classifications, path boundaries and privilege classification use the project policy", () => {
  const policy = readRiskPolicy({
    defaultRisk: "medium",
    paths: { "CORE\\wire": "critical", migrations: "low" },
    tasks: { export: "low", security: "high" },
    privileges: { contract_change: "critical" },
  });
  assert.deepEqual(stagesFor(assessRisk(policy, "docs", ["docs"], "edit")), [
    "plan",
    "implement",
    "verify",
    "review",
    "accept",
  ]);
  assert.equal(assessRisk(policy, "later", ["migrations"], "edit"), "medium");
  assert.equal(assessRisk(policy, "export", ["src/export.ts"], "edit"), "medium");
  assert.equal(assessRisk(policy, "export", ["core/wireless"], "edit"), "medium");
  assert.equal(assessRisk(policy, "security", ["src/security.ts"], "edit"), "high");
  for (const scope of ["core", "core/WIRE/contracts.ts", "."]) {
    assert.equal(assessRisk(policy, "export", [scope], "edit"), "critical");
  }
  assert.equal(assessRisk(policy, "export", ["src/export.ts"], "contract_change"), "critical");
});

test("a previously sealed task rule cannot lower the default for a reused task ID", () => {
  const captured = {
    ...readRiskPolicy(undefined),
    defaultRisk: "critical",
    tasks: { "1.1": "low" },
  };
  const policy = readSealedRiskPolicy(JSON.parse(JSON.stringify(captured)));
  assert.deepEqual(policy, captured);
  for (const scope of ["src/export.ts", "src/billing.ts"]) {
    assert.equal(assessRisk(policy, "1.1", [scope], "edit"), "critical");
  }
});

test("rejects invalid policy and event values and restores only the captured policy", () => {
  assert.throws(() => readRiskPolicy({ paths: { "../outside": "high" } }), /without traversal/);
  assert.throws(
    () => readRiskPolicy({ paths: { "Core/a": "high", "core\\a": "low" } }),
    /duplicate entry/,
  );
  assert.throws(() => readRiskPolicy({ privileges: { deploy: "critical" } }), /unknown.*deploy/i);
  assert.throws(() => readRiskPolicy({ tasks: { export: "urgent" } }), /riskPolicy.tasks.export/);
  assert.throws(() => readRiskPolicy({ defaultRsk: "low" }), /unknown.*defaultRsk/i);
  const defaultPolicy = readRiskPolicy(undefined);
  const captured = { ...defaultPolicy, paths: {}, tasks: { export: "medium" } };
  const stored: unknown = JSON.parse(JSON.stringify(captured));
  assert.deepEqual(readSealedRiskPolicy(stored), captured);
  assert.throws(
    () => readSealedRiskPolicy({ ...captured, privileges: {} }),
    /riskPolicy.privileges/,
  );
  assert.deepEqual(readRiskPolicy(defaultPolicy), defaultPolicy);
  const observation = {
    kind: "observe",
    taskId: "export",
    action: "edit",
    scope: [],
    revision: "candidate-a",
  };
  for (const path of ["/tmp", "src/../migrations", "C:\\tmp", "src//export.ts"]) {
    assert.throws(() => readPolicyEvent({ ...observation, scope: [path] }), /without traversal/);
  }
  assert.throws(() => readPolicyEvent({ ...observation, action: "publish" }), /unknown.*action/i);
  assert.throws(() => readPolicyEvent({ ...observation, reason: "unexpected" }), /unknown.*field/i);
  assert.throws(
    () => readPolicyEvent({ ...observation, scope: [42] }),
    /path must be a non-empty string/i,
  );
  assert.throws(
    () => readPolicyEvent({ ...observation, revision: "" }),
    /revision must be a non-empty string/i,
  );
});
