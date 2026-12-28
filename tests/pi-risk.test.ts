import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitFixture, commitRisk } from "./fixtures/pi-risk.js";

test("the sealed tree recognizes the same grant spelling as the native worker", async (t) => {
  const run = await recoveryProject(t, "approve");
  const path = "openspec/changes/fix-quantity/tasks.md";
  const tasks = readFileSync(join(run.target.project, path), "utf8");
  const grant = process.platform === "win32" ? "SRC\\QUANTITY.MJS" : "src\\quantity.mjs";
  commitFixture(run.target, path, tasks.replace('"src/quantity.mjs"', JSON.stringify(grant)));
  const report = reportOf((await run.startRun().done).stdout);
  assert.equal(report.status, "accepted");
  assert.deepEqual(report.attempts[0]?.candidate.paths, ["src/quantity.mjs"]);
  assert.equal(run.provider.arrivals.length, 6);
});

for (const mode of [
  "high-approve",
  "high-repair",
  "high-missing",
  "approve",
  "design-rejected",
  "design-stale",
  "design-no-read",
] as const) {
  test(`high risk reviews the pinned design before Plan: ${mode}`, async (t) => {
    const run = await recoveryProject(t, mode);
    commitRisk(run.target, { paths: { "src/quantity.mjs": "high" }, tasks: { "1.1": "low" } });
    const result = await run.startRun().done;
    const report = reportOf(result.stdout);
    const accepted = mode === "high-approve" || mode === "high-repair";
    assert.equal(report.status, accepted ? "accepted" : "unverified");
    const { architecture } = report;
    assert.ok(architecture);
    assert.equal(architecture.receipt.role, "architect");
    assert.equal(architecture.receipt.initialMessages, 0);
    assert.deepEqual(architecture.receipt.tools, ["read"]);
    if (mode === "design-no-read") {
      assert.match(architecture.error ?? "", /Missing independent Architecture read/u);
      assert.equal(architecture.result, undefined);
    } else if (mode === "design-stale") {
      assert.match(architecture.error ?? "", /Incompatible Architecture binding/u);
      assert.equal(architecture.result, undefined);
    } else {
      assert.equal(architecture.result?.binding.requirementsDigest, report.requirementsDigest);
      assert.equal(
        architecture.result?.decision,
        mode === "design-rejected" ? "changes_requested" : "approved",
      );
    }
    if (accepted || mode === "high-missing") {
      const attempt = report.attempts.at(-1);
      assert.equal(report.repairs, mode === "high-repair" ? 1 : 0);
      assert.ok(report.plan && attempt?.review?.result);
      assert.equal(attempt.review.result.decision, "approved");
      assert.ok(attempt.checks.every((check) => check.passed));
      assert.ok(report.plan.accepted.binding.architectureDigest);
      assert.notEqual(architecture.receipt.sessionId, report.plan.receipt.sessionId);
      const feature = attempt.feature;
      assert.ok(feature?.scenarios);
      assert.equal(feature.binding.candidateDigest, attempt.candidate.digest);
      assert.equal(feature.receipt.initialMessages, 0);
      assert.deepEqual(feature.receipt.tools, ["read"]);
      assert.equal(
        feature.scenarios.every((item) => item.passed),
        accepted,
      );
      if (accepted) {
        assert.deepEqual(report.acceptance?.verifiedScenarios, report.plan.accepted.scenarios);
        assert.equal(report.risk?.handoff, undefined);
      } else {
        assert.match(feature.scenarios[1]?.observation ?? "", /Missing renders zero/u);
        assert.equal(report.repairs, 0);
      }
    } else if (mode === "approve") {
      assert.equal(report.escalation?.path, "checks/quantity.test.mjs");
      assert.deepEqual(report.attempts, []);
    } else {
      assert.equal(report.plan, undefined);
      assert.deepEqual(report.attempts, []);
    }
    assert.equal(Boolean(report.acceptance), accepted);
    assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
    const expected = {
      "high-approve": 10,
      "high-repair": 14,
      "high-missing": 10,
      approve: 5,
      "design-no-read": 1,
      "design-rejected": 2,
      "design-stale": 2,
    };
    assert.equal(run.provider.arrivals.length, expected[mode]);
  });
}

test("critical risk stops before dispatch even when the working tree removes the rule", async (t) => {
  const level = "critical";
  const run = await recoveryProject(t, "approve");
  commitRisk(run.target, { paths: { "src/quantity.mjs": level }, tasks: { "1.1": "low" } });
  const result = await run.startRun().done;
  assert.equal(result.code, 1);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "unverified");
  assert.ok(report.risk);
  assert.equal(report.risk.level, level);
  assert.deepEqual(report.risk.stages, [
    "architecture",
    "plan",
    "implement",
    "verify",
    "review",
    "accept",
  ]);
  assert.match(report.reason ?? "", /architecture.*independent feature acceptance/u);
  assert.match(report.reason ?? "", /explicit developer approval/u);
  assert.equal(report.architecture, undefined);
  assert.equal(report.plan, undefined);
  assert.equal(report.acceptance, undefined);
  assert.deepEqual(report.attempts, []);
  assert.deepEqual(report.budget.reservations, []);
  assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
  assert.equal(run.provider.arrivals.length, 0);
});

test("task and default policy cannot lower each other and medium retains independent Review", async (t) => {
  const run = await recoveryProject(t, "approve");
  commitRisk(run.target, { defaultRisk: "medium", tasks: { "1.1": "low" } });
  const report = reportOf((await run.startRun().done).stdout);
  assert.equal(report.risk?.level, "medium");
  assert.equal(report.status, "accepted");
  assert.equal(report.attempts[0]?.review?.result?.decision, "approved");
  assert.equal(run.provider.arrivals.length, 6);
});

test("invalid committed policy fails before dispatch", async (t) => {
  const run = await recoveryProject(t, "approve");
  commitRisk(run.target, { tasks: { "1.1": "urgent" } });
  const result = await run.startRun().done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /riskPolicy.tasks.1.1/u);
  assert.equal(run.provider.arrivals.length, 0);
});

for (const mode of ["contract-request", "contract-repair"] as const) {
  test(`a contract request fences the current writer and later edits in the same batch: ${mode}`, async (t) => {
    const run = await recoveryProject(t, mode, undefined, {
      preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
      env: { PI_TEST_STDOUT_TTY: "1" },
    });
    const repair = mode === "contract-repair";
    if (repair) {
      commitRisk(run.target, { tasks: { "1.1": "high" } });
    }
    const first = await run.startRun(repair).done;
    const summary = JSON.parse(first.stdout);
    const file = join(run.target.state, summary.report);
    const before = reportOf(readFileSync(file, "utf8"));
    const token = before.pending?.token;
    const stopped = repair ? await run.resume(before.runId, token).done : first;
    const report = reportOf(readFileSync(file, "utf8"));
    const writer = (repair ? report.executions : report.implementations).at(-1);
    assert.equal(report.status, "unverified");
    assert.ok(writer && report.escalation);
    assert.equal(report.escalation.action, "contract_change");
    assert.equal(report.escalation.path, "contracts/private.json");
    assert.equal(report.escalation.originalLevel, repair ? "high" : "low");
    assert.equal(report.escalation.invocationId, writer.invocationId);
    assert.equal(report.escalation.requirementsDigest, report.requirementsDigest);
    assert.equal(report.risk?.level, "high");
    assert.equal(writer.status, "failed");
    assert.equal(report.repairs, repair ? 1 : 0);
    assert.equal(report.attempts.length, repair ? 1 : 0);
    assert.deepEqual(report.attempts, repair ? before.attempts : []);
    assert.equal(report.acceptance, undefined);
    assert.equal(report.pending, undefined);
    assert.ok(!existsSync(join(writer.root, "contracts/private.json")));
    const source = readFileSync(join(writer.root, "src/quantity.mjs"));
    const original = repair
      ? readFileSync(join(before.attempts[0]?.root ?? "", "src/quantity.mjs"))
      : run.target.sourceBytes;
    assert.deepEqual(source, original);
    assert.match(stopped.stderr, /Write blocked.*Expanded scope/u);
    assert.doesNotMatch(stopped.stdout + stopped.stderr, /private\.json|contract_change/u);
    assert.equal((await run.resume(report.runId, token ?? "stale").done).code, 1);
    assert.equal((await run.resume(report.runId).done).stdout, stopped.stdout);
    assert.equal(run.provider.arrivals.length, repair ? 9 : 3);
  });
}

for (const mode of ["approve", "repair"] as const) {
  test(`sealing refuses unrequested changes before verification: ${mode}`, async (t) => {
    const repair = mode === "repair";
    const edit = repair ? "repair_edit" : "edit_1";
    const run = await recoveryProject(t, mode, (body) => {
      if (!body.includes(`"tool_call_id":"${edit}"`)) {
        return;
      }
      // Add drift after the real Pi edit, outside the tool hook.
      const owner = readdirSync(run.target.state, { withFileTypes: true }).find((entry) =>
        entry.isDirectory(),
      );
      assert.ok(owner);
      const root = join(run.target.state, owner.name, repair ? "candidate-repair-1" : "candidate");
      mkdirSync(join(root, "misc"));
      writeFileSync(join(root, "misc/extra.txt"), "unexpected");
      if (repair) {
        mkdirSync(join(root, "contracts"));
        renameSync(join(root, ".pi/extensions/forbidden.ts"), join(root, "contracts/extra.txt"));
      }
    });
    const result = await run.startRun().done;
    assert.equal(result.code, 1);
    const report = reportOf(result.stdout);
    assert.equal(report.status, "unverified");
    assert.ok(report.escalation?.tree);
    assert.equal(report.escalation.path, repair ? "contracts/extra.txt" : "misc/extra.txt");
    assert.equal(report.risk?.level, repair ? "high" : "low");
    assert.match(report.reason ?? "", /Verification stopped on an observed change/u);
    assert.equal(report.acceptance, undefined);
    assert.equal(report.attempts.length, repair ? 1 : 0);
    assert.equal(report.repairs, repair ? 1 : 0);
    assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
    assert.equal(run.provider.arrivals.length, repair ? 8 : 4);
  });
}
