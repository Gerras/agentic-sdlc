import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { ObservationKind } from "../v2/check-observations.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { type RunState, readTransactionalRun, writeRun } from "../v2/workflow-state.js";
import { event, recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

/** Delivers intentionally incompatible evidence in the actual native document after the CLI owner stops. */
async function alterEvidence(directory: string, alter: (state: RunState) => void) {
  const storage = await openRunStorage(join(directory, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    await root.commit(async (tx) => {
      const state = await readTransactionalRun(tx, root.id);
      assert.equal(state.status, "running");
      alter(state);
      await writeRun(tx, root.id, state);
    }, ctx);
  } finally {
    await harness.close(ctx);
  }
}

for (const stale of [
  "review-binding",
  "fabricated-pass",
  "missing-receipt",
  "candidate-drift",
] as const) {
  test(`Accept A refuses ${stale} despite its earlier genuine passing check and approval`, async (context) => {
    const run = await recoveryProject(context, "correct-first", undefined, {
      preload: new URL("./fixtures/pi-terminal-probe.js", import.meta.url),
      env: { PI_TEST_KILL_AT: "Review approved" },
    });
    const initial = run.startRun();
    const admitted = await event(initial.admitted);
    const stopped = await initial.done;
    assert.notEqual(stopped.code, 0, stopped.stderr);
    assert.match(stopped.stderr, /Review approved [0-9a-f-]+ PID \d+/u);
    assert.equal(run.provider.requests.length, 6);
    const directory = join(run.target.state, admitted.runId);
    await alterEvidence(directory, (state) => {
      const attempt = state.attempts[0];
      const check = attempt?.checks[0];
      assert.ok(attempt?.review?.result && check?.passed);
      assert.equal(attempt.review.result.decision, "approved");
      switch (stale) {
        case "review-binding":
          attempt.review.binding.candidateDigest = "0".repeat(64);
          break;
        case "fabricated-pass": {
          // Preserve the previously passing flag and TAP, but omit the actual registered-test observations.
          const global = check.observations?.find(
            (item) => item.kind === ObservationKind.Summary && item.file === null,
          );
          assert.ok(global);
          check.stderr = `${JSON.stringify(global)}\n`;
          break;
        }
        case "missing-receipt":
          attempt.checks = [];
          break;
        case "candidate-drift":
          writeFileSync(join(attempt.root, "src", "quantity.mjs"), "changed after approval");
          break;
      }
    });
    const reopened = await run.resume(admitted.runId).done;
    assert.equal(reopened.code, 1, reopened.stderr);
    const report = reportOf(readFileSync(join(directory, "report.json"), "utf8"));
    assert.equal(report.status, "unverified");
    assert.equal(report.acceptance, undefined);
    assert.equal(run.provider.requests.length, 6);
    assert.notEqual(report.reason, undefined);
    if (stale === "candidate-drift") {
      assert.match(report.reason ?? "", /Candidate bytes changed/u);
    }
    if (stale === "review-binding") {
      assert.match(report.reason ?? "", /Acceptance Review binding/u);
    }
  });
}

test("the real repaired candidate never accepts pre-review evidence from A on B", async (context) => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let held = false;
  const run = await recoveryProject(context, "durable-repair", async (body) => {
    if (!held && body.includes("Independently review") && body.includes("parentDigest")) {
      held = true;
      reached.resolve();
      await release.promise;
    }
  });
  context.after(() => release.resolve());
  const initial = run.startRun();
  const admitted = await event(initial.admitted);
  await event(reached.promise);
  process.kill(admitted.pid, "SIGKILL");
  release.resolve();
  assert.notEqual((await initial.done).code, 0);
  const calls = run.provider.requests.length;
  const directory = join(run.target.state, admitted.runId);
  await alterEvidence(directory, (state) => {
    const [a, b] = state.attempts;
    assert.ok(a && b && a.checks[0]?.passed && b.checks[0]?.passed);
    assert.notEqual(a.candidate.digest, b.candidate.digest);
    assert.equal(b.checks.length, 2);
    b.checks[0] = a.checks[0];
  });
  const reopened = await run.resume(admitted.runId).done;
  assert.equal(reopened.code, 1, reopened.stderr);
  const report = reportOf(reopened.stdout);
  assert.equal(report.status, "unverified");
  assert.equal(report.acceptance, undefined);
  assert.equal(report.attempts[1]?.review, undefined);
  assert.equal(report.attempts[1]?.checks[0]?.digest, report.attempts[0]?.candidate.digest);
  assert.notEqual(report.attempts[1]?.checks[0]?.digest, report.attempts[1]?.candidate.digest);
  assert.equal(run.provider.requests.length, calls);
});
