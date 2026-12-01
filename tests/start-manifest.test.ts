import assert from "node:assert/strict";
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRequirement } from "../src/controller/intake/openspec.js";
import {
  canonicalStartRequest,
  captureStartInputs,
  prospectiveRevision,
} from "../src/controller/runs/manifest.js";
import {
  change,
  createProject,
  snapshot,
  stockSchema,
  writeFixture,
} from "./fixtures/intake-cli.js";
import {
  blank,
  exportBaseline,
  seedExisting,
  taskOne,
  tasksDocument,
  taskTwo,
  zero,
} from "./fixtures/intake-export.js";

const mappings = { "1.1": taskOne, "1.2": taskTwo };

test("fingerprints canonical target and explicit request inputs across changed mutable defaults", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "docs", "openspec");
  seedExisting(specRoot, tasksDocument(mappings, false));
  const original = { project, specRoot, change };
  const first = await canonicalStartRequest(original);
  const aliased = await canonicalStartRequest({ ...original, specRoot: "docs/./openspec" });
  assert.deepEqual(aliased, first);
  assert.deepEqual(first.request, original);

  writeFixture(specRoot, { "harness.json": '{"checks":["unit","lint"]}\n' });
  const after = await canonicalStartRequest(original);
  assert.equal(first.fingerprint, after.fingerprint);
  for (const explicit of [
    { revision: "pinned-revision" },
    { workflow: "delivery" },
    { requirement: "Preserve zero." },
  ]) {
    assert.notEqual(
      (await canonicalStartRequest({ ...original, ...explicit })).fingerprint,
      first.fingerprint,
    );
  }
});

test("captures effective intake while keeping generated reports and progress out of planning identity", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "docs", "openspec");
  seedExisting(specRoot, tasksDocument(mappings, false));
  writeFixture(project, { "src/user-work.ts": "local work outside a versioned base\n" });
  writeFixture(specRoot, { "harness.json": '{"checks":["unit","future"]}\n' });
  const target = { project, specRoot, change };
  const before = snapshot(project);
  const first = await captureStartInputs(target);
  assert.deepEqual(snapshot(project), before);
  assert.equal(first.manifest.base.kind, "planning-files");
  assert.equal(first.manifest.toolchain.node.version, process.version);
  assert.equal(first.manifest.toolchain.openSpec.version, "2.2.0");
  assert.deepEqual(first.manifest.checkNames, ["unit", "future"]);
  const { riskPolicy, ...fixturePolicy } = first.manifest.policy;
  assert.deepEqual(fixturePolicy, {
    workflow: "delivery",
    workflowVersion: 1,
    mode: "deterministic",
    providerCalls: 0,
  });
  assert.equal(riskPolicy.defaultRisk, "low");
  assert.deepEqual(first.manifest.scenarios, first.intake.scenarios);
  assert.deepEqual(first.intake.initialTaskIds, ["1.1"]);
  assert.equal(first.intake.project, project);
  assert.equal(first.intake.specRoot, specRoot);
  assert.match(first.manifest.scenarios.find(({ id }) => id === zero)?.text ?? "", /`0`/);
  assert.match(first.manifest.scenarios.find(({ id }) => id === blank)?.text ?? "", /blank/);
  assert.ok(first.manifest.planningFiles.some(({ path }) => path === "specs/export/spec.md"));
  assert.ok(!first.manifest.planningFiles.some(({ path }) => path.includes("unrelated")));

  writeFixture(specRoot, {
    [`changes/${change}/verification.md`]: "Generated index\n",
    [`changes/${change}/runs/run-id/verification.md`]: "Generated report\n",
    [`changes/${change}/.harness-start`]: "Generated receipt\n",
    [`changes/${change}/runs/.ledger`]: "Generated ledger receipt\n",
  });
  const reported = await captureStartInputs(target);
  assert.deepEqual(reported.manifest, first.manifest);

  writeFixture(specRoot, {
    [`changes/${change}/tasks.md`]: tasksDocument(mappings, true),
  });
  const progressed = await captureStartInputs(target);
  assert.deepEqual(progressed.manifest.base, first.manifest.base);
  assert.deepEqual(progressed.manifest.tasks, first.manifest.tasks);
  assert.deepEqual(progressed.manifest.planningFiles, first.manifest.planningFiles);
  assert.equal(progressed.manifest.planningDigest, first.manifest.planningDigest);
  assert.notEqual(progressed.manifest.intakeDigest, first.manifest.intakeDigest);
  assert.notEqual(progressed.manifest.digest, first.manifest.digest);
  assert.deepEqual(progressed.intake.initialTaskIds, []);

  writeFixture(specRoot, {
    "specs/export/spec.md": exportBaseline.replace("leaves the cell blank", "writes an empty cell"),
  });
  const revised = await captureStartInputs(target);
  assert.notEqual(revised.manifest.digest, first.manifest.digest);
  assert.match(revised.manifest.scenarios.find(({ id }) => id === blank)?.text ?? "", /empty cell/);
  assert.match(first.manifest.scenarios.find(({ id }) => id === blank)?.text ?? "", /blank/);
});

test("prospective revision equals the captured revision after publishing a stock requirement", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const preparedRoot = join(project, "stage", "openspec");
  writeFixture(specRoot, {
    "config.yaml": `${stockSchema}context: Target instructions\n`,
    "harness.json": '{"checks":["unit"]}\n',
  });
  writeFixture(preparedRoot, { "config.yaml": stockSchema });
  await createRequirement(preparedRoot, change, "Preserve zero.");
  const target = { project, specRoot, change };
  const expected = await prospectiveRevision(target, preparedRoot);
  mkdirSync(join(specRoot, "changes"));
  renameSync(join(preparedRoot, "changes", change), join(specRoot, "changes", change));
  const captured = await captureStartInputs(target);
  assert.equal(captured.manifest.base.revision, expected);
  assert.equal(captured.intake.status, "planning_required");
});

test("rejects a target schema shadow before using the frozen stock copy", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  seedExisting(specRoot, tasksDocument(mappings, false));
  writeFixture(specRoot, {
    "schemas/spec-driven/schema.yaml": "name: spec-driven\nversion: 1\nartifacts: []\n",
  });
  await assert.rejects(
    captureStartInputs({ project, specRoot, change }),
    /stock spec-driven schema/,
  );
});

test("pins the effective risk policy from the selected root's frozen profile", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "docs", "openspec");
  seedExisting(specRoot, tasksDocument(mappings, false));
  const target = { project, specRoot, change };
  const configured = {
    defaultRisk: "medium",
    paths: { "api/contracts": "high" },
    tasks: { "1.1": "critical" },
    privileges: { privileged_command: "critical" },
  };
  writeFixture(project, {
    "openspec/harness.json": '{"checks":["unrelated"],"riskPolicy":{"defaultRisk":"low"}}',
  });
  writeFixture(specRoot, {
    "harness.json": JSON.stringify({ checks: ["unit"], riskPolicy: configured }),
  });
  const first = await captureStartInputs(target);
  assert.equal(first.manifest.policy.riskPolicy.defaultRisk, "medium");
  assert.deepEqual(first.manifest.policy.riskPolicy.tasks, configured.tasks);
  assert.equal(first.manifest.policy.riskPolicy.paths["api/contracts"], "high");
  assert.deepEqual(first.manifest.checkNames, ["unit"]);

  writeFixture(specRoot, {
    "harness.json": '{"checks":["unit"],"riskPolicy":{"defaultRisk":"high"}}',
  });
  const second = await captureStartInputs(target);
  assert.equal(second.manifest.policy.riskPolicy.defaultRisk, "high");
  assert.equal(first.manifest.policy.riskPolicy.defaultRisk, "medium");
  assert.notEqual(second.manifest.digest, first.manifest.digest);

  writeFixture(specRoot, {
    "harness.json": '{"checks":["unit"],"riskPolicy":{"defaultRisk":"typo"}}',
  });
  await assert.rejects(captureStartInputs(target), /riskPolicy/);
});
