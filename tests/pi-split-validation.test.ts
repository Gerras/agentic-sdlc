import assert from "node:assert/strict";
import { test } from "node:test";
import { readRiskPolicy } from "../src/controller/policy/risk.js";
import { acceptPlan } from "../v2/bindings.js";
import { taskRisk } from "../v2/risk.js";

test("a split cannot change the parent, borrow a sibling grant or lose required coverage", () => {
  const source = {
    id: "1.1",
    checked: false,
    description: "Render quantities",
    dependsOn: [],
    scenarios: ["stored", "missing"],
    checks: ["quantity", "blank"],
    writeScope: ["src/quantity.mjs"],
  };
  const policy = readRiskPolicy({ tasks: { "1.1": "medium", "1.3": "critical" } });
  const authority = {
    parentInvocationId: "original",
    parentPlanDigest: "parent",
    decisionDigest: "approved-revision",
    occupiedTaskIds: ["1.0", "1.1"],
    risk: taskRisk(policy, source),
  };
  const binding = {
    runId: "run",
    invocationId: "revision",
    requirementsDigest: "inputs",
    taskId: source.id,
  };
  const result = {
    binding,
    scenarios: source.scenarios,
    checks: source.checks,
    writeScope: source.writeScope,
    steps: ["Preserve zero"],
  };
  const child = {
    id: "1.2",
    sourceTaskId: source.id,
    dependsOn: [source.id],
    scenarios: ["missing"],
    checks: ["blank"],
    writeScope: source.writeScope,
    steps: ["Render blank"],
  };
  const revision = {
    parentInvocationId: authority.parentInvocationId,
    parentPlanDigest: authority.parentPlanDigest,
    prerequisite: { scenarios: ["stored"], checks: ["quantity"] },
    child,
  };
  const response = JSON.stringify({ ...result, revision });
  assert.throws(() => acceptPlan(response, binding, source), /Invalid split parent/u);
  const plan = acceptPlan(response, binding, source, authority);
  assert.notEqual(plan.digest, acceptPlan(JSON.stringify(result), binding, source).digest);
  assert.notEqual(
    plan.digest,
    acceptPlan(response, binding, source, { ...authority, decisionDigest: "new-decision" }).digest,
  );
  for (const [change, error] of [
    [{ parentInvocationId: "other" }, /Invalid split parent/u],
    [{ parentPlanDigest: "other" }, /Invalid split parent/u],
    [{ child: { ...child, sourceTaskId: undefined } }, /Task 1.2 must identify/u],
    [{ child: { ...child, sourceTaskId: ["1.0", "1.1"] } }, /Task 1.2 must identify/u],
    [{ child: { ...child, sourceTaskId: "1.0" } }, /Task 1.2 must identify/u],
    [{ child: { ...child, id: "1.0" } }, /Task 1.0 already exists/u],
    [{ child: { ...child, id: "1.3" } }, /scope or risk authorization/u],
    [{ child: { ...child, dependsOn: ["1.2"] } }, /cyclic prerequisite/u],
    [{ child: { ...child, dependsOn: ["unknown"] } }, /unknown prerequisite/u],
    [{ child: { ...child, dependsOn: [] } }, /depend on its source/u],
    [{ child: { ...child, checks: ["unknown"] } }, /unknown check/u],
    [{ child: { ...child, checks: [] } }, /retain each check/u],
    [{ child: { ...child, scenarios: ["stored"] } }, /retain each scenario/u],
    [{ child: { ...child, scenarios: [] } }, /retain each scenario/u],
    [{ child: { ...child, writeScope: ["src"] } }, /scope or risk authorization/u],
    [{ child: { ...child, writeScope: ["../src"] } }, /without traversal/u],
  ] as const) {
    const proposal = JSON.stringify({ ...result, revision: { ...revision, ...change } });
    assert.throws(() => acceptPlan(proposal, binding, source, authority), error);
  }
});
