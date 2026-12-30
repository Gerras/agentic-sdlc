import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { artifactDigest } from "../v2/bindings.js";
import { alterEvidence } from "./fixtures/pi-evidence.js";
import { change } from "./fixtures/pi-project.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { verifyExport } from "./fixtures/pi-verify-export.js";

test("a local split binds both tasks to the reviewed source and verifies cumulative delivery", async (t) => {
  const run = await recoveryProject(t, "split-proposal");
  const args = ["--project", run.target.project, "--change", change, "--await-plan-approval"];
  const first = reportOf((await run.launch(args).done).stdout);
  const { runId, pending } = first;
  assert.ok(pending?.kind === "approve-plan" && first.plan);
  const revised = await run.resume(runId, `revise:${pending.token}`).done;
  assert.ok(revised.stdout, revised.stderr);
  const report = reportOf(revised.stdout);
  const split = report.plan?.accepted.revision;
  assert.ok(split && report.pending?.kind === "approve-plan");
  assert.deepEqual(report.replan?.previousPlan, first.plan);
  assert.equal(split.parentInvocationId, first.plan.receipt.invocationId);
  assert.equal(split.parentPlanDigest, first.plan.accepted.digest);
  assert.equal(split.decisionDigest, artifactDigest(report.decisions[0]));
  assert.deepEqual(split.prerequisite.checks, ["quantity"]);
  assert.deepEqual(split.child.checks, ["blank"]);
  assert.equal(split.child.sourceTaskId, pending.task);
  assert.deepEqual(split.child.dependsOn, [pending.task]);
  assert.deepEqual(split.child.writeScope, pending.scope);
  assert.equal(report.pending.planDigest, report.plan?.accepted.digest);
  assert.deepEqual(report.pending.split, {
    prerequisiteId: "1.1",
    childId: "1.2",
    supported: true,
  });
  assert.deepEqual(report.pending.choices, ["approve", "stop"]);
  assert.equal(report.traversals.run.used, 1);
  const refused = await run.resume(runId, `approve:${pending.token}`).done;
  assert.match(refused.stderr, /Conflicting Plan decision/u);
  assert.equal((await run.resume(runId).done).stdout, revised.stdout);
  const approved = await run.resume(runId, `approve:${report.pending.token}`).done;
  assert.equal(approved.code, 0, approved.stderr);
  const final = reportOf(approved.stdout);
  const { prerequisite, attempts } = final;
  const child = attempts[0];
  assert.ok(prerequisite && child && final.acceptance);
  assert.deepEqual(final.plan, report.plan);
  assert.deepEqual(final.traversals, report.traversals);
  assert.equal(final.repairs, 0);
  assert.equal(final.implementations.length, 2);
  assert.notEqual(prerequisite.root, child.root);
  assert.deepEqual(
    prerequisite.checks.map(({ name }) => name),
    ["quantity"],
  );
  assert.deepEqual(
    child.checks.map(({ name }) => name),
    ["quantity", "blank"],
  );
  for (const [attempt, id] of [
    [prerequisite, "1.1"],
    [child, "1.2"],
  ] as const) {
    assert.equal(attempt.candidate.binding.taskId, id);
    assert.equal(attempt.review?.binding.taskId, id);
    assert.equal(attempt.review?.result?.decision, "approved");
    assert.ok(attempt.checks.every((check) => check.passed && check.binding.taskId === id));
  }
  assert.equal(final.acceptance.candidateDigest, child.candidate.digest);
  assert.equal(
    child.candidate.binding.prerequisiteDigest,
    artifactDigest({ prerequisite, writer: final.implementations[0] }),
  );
  const roles = [prerequisite, child].flatMap(({ implementation, review }) => [
    implementation,
    review?.receipt,
  ]);
  assert.equal(new Set(roles.map((role) => role?.sessionId)).size, 4);
  const invocations = [
    ...roles.map((role) => role?.invocationId),
    ...[...prerequisite.checks, ...child.checks].map(({ binding }) => binding.invocationId),
  ];
  assert.equal(new Set(invocations).size, 7);
  const checks = child.checks.map(({ name, file, phase, expectedTests }) => ({
    name,
    file,
    phase,
    tests: expectedTests,
  }));
  const { project, state } = run.target;
  verifyExport(project, final.base, prerequisite, checks, join(state, "parent-export"), "blank");
  verifyExport(project, final.base, child, checks, join(state, "child-export"));
  assert.deepEqual(final.acceptance.verifiedScenarios, first.plan.accepted.scenarios);
  assert.equal(run.provider.arrivals.length, 12);
  assert.equal((await run.resume(runId).done).stdout, approved.stdout);
  assert.equal(run.provider.arrivals.length, 12);
});

test("a split cannot borrow the Repair route", async (t) => {
  const run = await recoveryProject(t, "split-proposal");
  const start = await run.launch([
    "--project",
    run.target.project,
    "--change",
    change,
    "--await-plan-approval",
    "--await-repair-approval",
  ]).done;
  const first = reportOf(start.stdout);
  assert.ok(first.pending?.kind === "approve-plan");
  const result = await run.resume(first.runId, `revise:${first.pending.token}`).done;
  const { pending } = reportOf(result.stdout);
  assert.ok(pending?.kind === "approve-plan");
  assert.equal(pending.split?.supported, false);
  assert.deepEqual(pending.choices, ["stop"]);
  assert.equal(run.provider.arrivals.length, 4);
});

test("the terminal checks the parent before showing a split or accepting Stop", async (t) => {
  const run = await recoveryProject(t, "split-proposal", undefined, {
    preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
    env: { PI_TEST_STDIN_TTY: "1", PI_TEST_STDOUT_TTY: "1" },
  });
  const start = run.launch([
    "--project",
    run.target.project,
    "--change",
    change,
    "--await-plan-approval",
  ]);
  const { runId } = await event(start.admitted);
  await start.done;
  const dir = join(run.target.state, runId);
  const path = join(dir, "report.json");
  const first = reportOf(readFileSync(path, "utf8"));
  assert.ok(first.pending?.kind === "approve-plan" && first.plan);
  const revised = await run.resume(runId, `revise:${first.pending.token}`).done;
  assert.match(revised.stdout, /Split decision/u);
  const bytes = readFileSync(path, "utf8");
  const { pending } = reportOf(bytes);
  assert.ok(pending?.kind === "approve-plan");
  const args = ["--resume", runId, "--review-plan"];
  const prompt = run.launch(args);
  await event(prompt.picker);
  prompt.input("\x1b");
  const { stdout } = await prompt.done;
  assert.match(stdout, /Prerequisite: 1.1/u);
  assert.match(stdout, /Child: 1.2 \| Source: 1.1/u);
  assert.match(stdout, /Depends on: 1.1/u);
  assert.match(stdout, /Check: quantity/u);
  assert.match(stdout, /Check: blank/u);
  assert.match(stdout, /Render a missing quantity as a blank cell/u);
  assert.match(stdout, /Approve both tasks in order/u);
  assert.ok(!stdout.includes(pending.token));

  for (const field of ["steps", "producer"] as const) {
    await alterEvidence(
      dir,
      (state) => {
        const previous = state.replan?.previousPlan;
        assert.ok(previous);
        if (field === "steps") {
          previous.accepted.steps = ["Changed after review."];
        } else {
          previous.receipt.invocationId = "changed";
        }
      },
      "waiting",
    );
    const refused = await run.launch(args).done;
    assert.equal(refused.code, 1);
    assert.doesNotMatch(refused.stdout, /Up\/down to select/u);
    assert.equal((await run.resume(runId, `stop:${pending.token}`).done).code, 1);
    assert.equal(readFileSync(path, "utf8"), bytes);
    await alterEvidence(
      dir,
      (state) => {
        assert.ok(state.replan && first.plan);
        state.replan.previousPlan = first.plan;
      },
      "waiting",
    );
  }
  const confirm = run.launch(args);
  await event(confirm.picker);
  confirm.input("\x1b[B\r\r");
  await confirm.done;
  const final = reportOf(readFileSync(path, "utf8"));
  assert.equal(final.status, "unverified");
  assert.equal(final.decisions.at(-1)?.action, "stop");
  assert.equal(run.provider.arrivals.length, 4);
});
