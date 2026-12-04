import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { writeFixture } from "./fixtures/intake-cli.js";
import { resumeRun, statusRun } from "./fixtures/run-cli.js";
import {
  assertCheckpoint,
  checkpointRows,
  exportPath,
  implementationReceipt,
  queueImplement,
  runCli,
} from "./fixtures/run-implement.js";

test("concurrent CLI resumes commit one sealed Git candidate and preserve user edits", async (t) => {
  const queued = await queueImplement(t, "execute-implement");
  const { fixture, git, started, revision, planReceipt } = queued;
  writeFixture(fixture.project, { [exportPath]: "// User's staged edits\n" });
  git("add", "--", exportPath);
  const index = git("ls-files", "--stage");
  const userSource = "// User's unstaged edits\n";
  writeFixture(fixture.project, { [exportPath]: userSource });
  const sourceStatus = git("status", "--porcelain", "--", "src/");

  const resumes = await Promise.all([
    resumeRun(fixture, started.runId),
    resumeRun(fixture, started.runId),
  ]);
  const commits = resumes.filter(({ transition }) => transition === "committed");
  const [implemented] = commits;
  assert.ok(implemented);
  assert.equal(commits.length, 1);
  const peer = resumes.find((response) => response !== implemented);
  assert.ok(peer?.transition === "finished" || peer?.transition === "busy");
  const checkpoint = assertCheckpoint(queued, implemented.output);
  const repeated = await resumeRun(fixture, started.runId);
  assert.equal(repeated.transition, "finished");
  for (const response of [implemented, repeated, await statusRun(fixture, started.runId)]) {
    assert.equal(response.runId, started.runId);
    assert.equal(response.invocationId, started.invocationId);
    assert.equal(response.reportPath, started.reportPath);
    assert.partialDeepStrictEqual(response.output, { deliveryPlan: planReceipt });
    assert.deepEqual(
      implementationReceipt(response.output),
      implementationReceipt(implemented.output),
    );
  }
  assert.deepEqual(checkpointRows(fixture), checkpoint);
  assert.equal(git("rev-parse", "HEAD"), revision);
  assert.equal(git("ls-files", "--stage"), index);
  assert.equal(git("status", "--porcelain", "--", "src/"), sourceStatus);
  assert.equal(readFileSync(join(fixture.project, exportPath), "utf8"), userSource);
});

test("a fresh CLI resume recovers the Implement checkpoint after its committed reply is lost", async (t) => {
  const queued = await queueImplement(t, "interrupted-implement-reply");
  const { fixture, started } = queued;
  const preload = new URL("./fixtures/stage-commit-fault.js", import.meta.url).href;
  unlinkSync(started.reportPath);
  const interrupted = runCli(fixture, started.runId, ["resume"], ["--import", preload]);
  assert.equal(interrupted.status, 73, interrupted.stderr);
  assert.equal(interrupted.stdout, "");
  assert.equal(existsSync(started.reportPath), false);
  const checkpoint = checkpointRows(fixture);
  assert.equal(checkpoint.results.length, 1);

  const recovered = await resumeRun(fixture, started.runId);
  assert.equal(recovered.transition, "finished");
  assert.equal(recovered.runId, started.runId);
  assert.equal(recovered.invocationId, started.invocationId);
  assert.equal(recovered.reportPath, started.reportPath);
  assert.equal(existsSync(started.reportPath), true);
  assert.deepEqual(assertCheckpoint(queued, recovered.output), checkpoint);
  const status = await statusRun(fixture, started.runId);
  assert.deepEqual(implementationReceipt(recovered.output), implementationReceipt(status.output));
  assert.deepEqual(checkpointRows(fixture), checkpoint);
});

test("escalation after Plan commits holds Implement and preserves the accepted Plan receipt", async (t) => {
  const { fixture, started, planReceipt } = await queueImplement(t, "hold-queued-implement");
  const pending = checkpointRows(fixture);
  assert.equal(pending.results.length, 0);
  const escalated = runCli(fixture, started.runId, [
    "decide",
    "--task",
    "1.1",
    "--kind",
    "escalate",
    "--reason",
    "Resolve the missing-quantity contract first",
  ]);
  assert.equal(escalated.status, 0, escalated.stderr);

  for (let attempt = 0; attempt < 2; attempt++) {
    const held = await resumeRun(fixture, started.runId);
    assert.equal(held.transition, "blocked");
    assert.partialDeepStrictEqual(held.output, { deliveryPlan: planReceipt });
    assert.ok("policy" in held.output && isRecord(held.output.policy));
    assert.deepEqual(held.output.policy.eligibleTaskIds, []);
    assert.equal(Object.hasOwn(held.output, "deliveryImplementation"), false);
    assert.deepEqual(checkpointRows(fixture), pending);
  }
});

test("an unsupported Git base keeps the original Implement pending without producing a candidate", async (t) => {
  const { fixture, started, planReceipt } = await queueImplement(t, "unsupported-implement-base", {
    source: "export const unrelated = true;\n",
  });
  const pending = checkpointRows(fixture);
  assert.equal(pending.results.length, 0);
  assert.equal(pending.artifacts.length, 1);
  assert.equal(pending.dispatches.length, 2);

  const repeated = await resumeRun(fixture, started.runId);
  assert.equal(repeated.transition, "finished");
  assert.partialDeepStrictEqual(repeated.output, { deliveryPlan: planReceipt });
  assert.equal(Object.hasOwn(repeated.output, "deliveryImplementation"), false);
  assert.deepEqual(checkpointRows(fixture), pending);
});
