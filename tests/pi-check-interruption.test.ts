import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { digest } from "../v2/candidate.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { readRun } from "../v2/workflow-state.js";
import {
  checkInputs,
  docker,
  qualifyCheck,
  startedContainer,
} from "./fixtures/pi-check-process.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

for (const mode of ["kill", "close", "drift", "renamed"] as const) {
  test(`a ${mode} during a real check reconciles the exact process before recovery`, async (context) => {
    const run = await recoveryProject(context, "approve", undefined, {
      closeOnInput: mode === "close",
    });
    qualifyCheck(
      run.target,
      'async () => { await new Promise(resolve => setTimeout(resolve, 7000)); assert.equal(formatQuantity(0), "0"); }',
    );
    const initial = run.startRun();
    const admitted = await event(initial.admitted);
    const prior = await startedContainer(admitted.runId);
    context.after(() => {
      if (docker("ps", "-a", "--filter", `id=${prior.id}`, "--format", "{{.ID}}")) {
        docker("rm", "-f", prior.id);
      }
    });
    const root = join(run.target.state, admitted.runId, "candidate");
    const sealed = digest(root);
    if (mode === "close") {
      initial.close();
      assert.match((await initial.done).stderr, /Durable graceful close completed/u);
      assert.equal(docker("ps", "-a", "--filter", `id=${prior.id}`, "--format", "{{.ID}}"), "");
    } else {
      process.kill(admitted.pid, "SIGKILL");
      assert.notEqual((await initial.done).code, 0);
      assert.equal(docker("inspect", "--format", "{{.Id}}", prior.id), prior.id);
    }
    assert.equal(run.provider.requests.length, 4);
    if (mode === "drift") {
      writeFileSync(join(root, "src", "quantity.mjs"), "changed sealed source");
    } else if (mode === "renamed") {
      docker("rename", prior.id, `retired-${admitted.runId}`);
    }
    const resumed = await run.resume(admitted.runId).done;
    if (mode === "renamed") {
      assert.equal(resumed.code, 1);
      assert.match(resumed.stderr, /Recorded check container was renamed/u);
      assert.equal(docker("inspect", "--format", "{{.Id}}", prior.id), prior.id);
      assert.equal(run.provider.requests.length, 4);
      return;
    }
    if (mode === "drift") {
      assert.equal(resumed.code, 1);
      assert.match(resumed.stderr, /Candidate bytes changed|Candidate digest changed/u);
      assert.equal(docker("ps", "-a", "--filter", `id=${prior.id}`, "--format", "{{.ID}}"), "");
      assert.equal(run.provider.requests.length, 4);
      return;
    }
    assert.equal(resumed.code, 0, resumed.stderr);
    const accepted = reportOf(resumed.stdout);
    const attempt = accepted.attempts[0];
    assert.ok(attempt);
    assert.equal(accepted.runId, admitted.runId);
    assert.equal(accepted.status, "accepted");
    assert.equal(attempt.candidate.digest, sealed);
    assert.equal(digest(root), sealed);
    assert.equal(attempt.checks.length, 1);
    const receipt = attempt.checks[0];
    assert.ok(receipt);
    assert.equal(receipt.digest, sealed);
    assert.equal(receipt.passed, true);
    assert.notEqual(receipt.container, prior.id);
    assert.deepEqual(receipt.launch.prior, [
      {
        invocationId: prior.name.replace("/agentic-pi-", ""),
        container: prior.id,
        removed: mode !== "close",
      },
    ]);
    assert.equal(docker("ps", "-a", "--filter", `id=${prior.id}`, "--format", "{{.ID}}"), "");
    assert.equal(
      docker("ps", "-a", "--filter", `id=${receipt.container}`, "--format", "{{.ID}}"),
      "",
    );
    assert.equal(run.provider.requests.length, 6);
    const launches = checkInputs(join(run.target.state, admitted.runId));
    assert.equal(launches.length, 2);
    const reopened = await run.resume(admitted.runId).done;
    assert.equal(reopened.code, 0, reopened.stderr);
    assert.deepEqual(reportOf(reopened.stdout), accepted);
    assert.deepEqual(checkInputs(join(run.target.state, admitted.runId)), launches);
    assert.equal(run.provider.requests.length, 6);
    assert.ok(existsSync(accepted.reportPath));
  });
}

test("a committed check receipt survives interruption before Review commits", async (context) => {
  const reviewing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let held = false;
  const run = await recoveryProject(context, "approve", async (body) => {
    if (!held && body.includes("Independently review")) {
      held = true;
      reviewing.resolve();
      await release.promise;
    }
  });
  context.after(() => release.resolve());
  const initial = run.startRun();
  const admitted = await event(initial.admitted);
  await event(reviewing.promise);
  process.kill(admitted.pid, "SIGKILL");
  release.resolve();
  assert.notEqual((await initial.done).code, 0);
  const storage = await openRunStorage(join(run.target.state, admitted.runId, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  let persisted: Awaited<ReturnType<typeof readRun>>;
  try {
    const root = await harness.root(ctx);
    persisted = await readRun(harness, root.id, ctx);
    assert.equal(persisted.activeCheck, undefined);
    assert.equal(persisted.attempts[0]?.checks.length, 1);
    assert.equal(persisted.attempts[0]?.review, undefined);
  } finally {
    await harness.close(ctx);
  }
  const launchDirectory = join(run.target.state, admitted.runId);
  const launches = checkInputs(launchDirectory);
  assert.equal(launches.length, 1);
  const resumed = await run.resume(admitted.runId).done;
  assert.equal(resumed.code, 0, resumed.stderr);
  const accepted = reportOf(resumed.stdout);
  assert.equal(accepted.status, "accepted");
  assert.deepEqual(checkInputs(launchDirectory), launches);
  assert.deepEqual(accepted.attempts[0]?.checks, persisted.attempts[0]?.checks);
  assert.equal(accepted.budget.held, 1);
  assert.equal(run.provider.requests.length, 7);
  assert.deepEqual(reportOf((await run.resume(admitted.runId).done).stdout), accepted);
});
test("an oversized real check result faults without stranding its owned container", async (context) => {
  const run = await recoveryProject(context, "approve");
  qualifyCheck(
    run.target,
    '() => { console.log("x".repeat(2 * 1024 * 1024)); assert.equal(formatQuantity(0), "0"); }',
  );
  const initial = run.startRun();
  const admitted = await event(initial.admitted);
  const failed = await initial.done;
  assert.equal(failed.code, 1, failed.stderr);
  assert.match(failed.stderr, /Docker check exit could not be observed/u);
  const report = reportOf(
    readFileSync(join(run.target.state, admitted.runId, "report.json"), "utf8"),
  );
  assert.equal(report.status, "unverified");
  assert.equal(report.attempts[0]?.checks.length, 0);
  assert.equal(report.repairs, 0);
  assert.equal(report.repairCause, undefined);
  const container = report.activeCheck?.container;
  assert.ok(container);
  assert.equal(docker("ps", "-a", "--filter", `id=${container}`, "--format", "{{.ID}}"), "");
  assert.equal(run.provider.requests.length, 4);
  const resumed = await run.resume(admitted.runId).done;
  assert.equal(resumed.code, 1);
  assert.deepEqual(reportOf(readFileSync(report.reportPath, "utf8")), report);
  assert.equal(run.provider.requests.length, 4);
});

test("a held inference reservation at the ceiling cannot suppress reconciliation of an owned check", async (context) => {
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let held = false;
  const run = await recoveryProject(
    context,
    "approve",
    async () => {
      if (!held) {
        held = true;
        received.resolve();
        await release.promise;
      }
    },
    { maximumSubmissions: 5 },
  );
  context.after(() => release.resolve());
  qualifyCheck(
    run.target,
    'async () => { await new Promise(resolve => setTimeout(resolve, 7000)); assert.equal(formatQuantity(0), "0"); }',
  );
  const initial = run.startRun();
  const { runId, pid } = await event(initial.admitted);
  await event(received.promise);
  process.kill(pid, "SIGKILL");
  release.resolve();
  assert.notEqual((await initial.done).code, 0);
  const checking = run.resume(runId);
  const owner = await event(checking.admitted);
  const prior = await startedContainer(runId);
  context.after(() => {
    if (docker("ps", "-a", "--filter", `id=${prior.id}`, "--format", "{{.ID}}")) {
      docker("rm", "-f", prior.id);
    }
  });
  assert.equal(run.provider.requests.length, 5);
  process.kill(owner.pid, "SIGKILL");
  assert.notEqual((await checking.done).code, 0);
  const resumed = await run.resume(runId).done;
  assert.equal(resumed.code, 1, resumed.stderr);
  const blocked = reportOf(resumed.stdout);
  assert.equal(blocked.status, "budget_blocked");
  assert.equal(blocked.budget.held, 1);
  assert.equal(blocked.budget.remaining, 0);
  assert.equal(blocked.attempts[0]?.checks.length, 1);
  assert.equal(blocked.attempts[0]?.checks[0]?.passed, true);
  assert.equal(blocked.attempts[0]?.checks[0]?.launch.prior[0]?.container, prior.id);
  assert.equal(blocked.activeCheck, undefined);
  assert.equal(docker("ps", "-a", "--filter", `id=${prior.id}`, "--format", "{{.ID}}"), "");
  assert.equal(run.provider.requests.length, 5);
  assert.deepEqual(reportOf((await run.resume(runId).done).stdout), blocked);
  assert.equal(run.provider.requests.length, 5);
});
