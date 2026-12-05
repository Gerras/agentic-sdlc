import assert from "node:assert/strict";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { readStageMessage } from "../src/controller/workflow/messages.js";
import { observedFixturePass } from "../src/runner/fixture-check.js";
import { writeFixture } from "./fixtures/intake-cli.js";
import { deliveryEntryRows, resumeRun, statusRun } from "./fixtures/run-cli.js";
import {
  exportPath,
  implementationReceipt,
  queueImplement,
  runCli,
  sha256,
} from "./fixtures/run-implement.js";

const substitute = new URL("./fixtures/verify-check-loader.js", import.meta.url).href;
const loseReply = new URL("./fixtures/stage-commit-fault.js", import.meta.url).href;

/** Commits Implement and restores the pending Verify receipt from its normal CLI response. */
async function queueVerify(t: TestContext, key: string) {
  const queued = await queueImplement(t, key);
  const { fixture, started } = queued;
  const implemented = await resumeRun(fixture, started.runId);
  assert.equal(implemented.transition, "committed");
  const { successor } = implementationReceipt(implemented.output);
  assert.equal(successor.message, "invoke");
  assert.equal(successor.nodeId, "verify");
  return { ...queued, verification: successor };
}

/** Allows the success/restart case to run against the qualified Docker engine on demand. */
function checkFlags(forcedContext?: string) {
  const live = forcedContext === undefined && process.env.SDLC_TEST_DOCKER_CLI;
  return live
    ? {
        command: [
          "resume",
          "--docker-cli",
          live,
          "--docker-context",
          process.env.SDLC_TEST_DOCKER_CONTEXT ?? "default",
        ],
        preload: [],
      }
    : {
        command: [
          "resume",
          "--docker-cli",
          process.execPath,
          "--docker-context",
          forcedContext ?? "fixture-pass",
        ],
        preload: ["--import", substitute],
      };
}

/** Validates the Verify result and Review invocation returned by the CLI. */
function verificationReceipt(output: unknown) {
  assert.ok(isRecord(output) && isRecord(output.deliveryVerification));
  const result = readStageMessage(output.deliveryVerification.result);
  const successor = readStageMessage(output.deliveryVerification.successor);
  assert.equal(result.message, "result");
  assert.equal(successor.message, "invoke");
  return { result, successor };
}

test("a fresh CLI restores passing Verify evidence and one Review after the commit reply is lost", async (t) => {
  const { fixture, started, verification } = await queueVerify(t, "verify-after-commit");
  const userSource = 'throw new Error("mutable checkout must stay outside the runner");\n';
  writeFixture(fixture.project, { [exportPath]: userSource });
  assert.equal((await resumeRun(fixture, started.runId)).transition, "finished");
  assert.equal(deliveryEntryRows(fixture).length, 3);
  const { command, preload } = checkFlags();
  unlinkSync(started.reportPath);
  const interrupted = runCli(fixture, started.runId, command, [...preload, "--import", loseReply]);
  assert.equal(interrupted.status, 73, interrupted.stderr);
  assert.equal(interrupted.stdout, "");

  const recovered = await resumeRun(fixture, started.runId);
  assert.equal(recovered.transition, "finished");
  assert.equal(recovered.runId, started.runId);
  assert.equal(recovered.reportPath, started.reportPath);
  const { result, successor } = verificationReceipt(recovered.output);
  assert.equal(result.attemptId, verification.attemptId);
  assert.equal(result.outcome, "passed");
  assert.equal(result.outputs.evidence?.type, "check-evidence@1");
  assert.equal(successor.nodeId, "review");
  assert.deepEqual(
    { ...successor.inputs },
    { ...verification.inputs, evidence: result.outputs.evidence },
  );
  const dispatches = deliveryEntryRows(fixture);
  assert.equal(dispatches.length, 4);
  assert.equal(dispatches.filter((row) => row.node_id === "review").length, 1);

  using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"), { readOnly: true });
  const artifact = database
    .prepare("SELECT bytes FROM workflow_artifacts WHERE digest = ?")
    .get(result.outputs.evidence.digest);
  assert.ok(artifact?.bytes instanceof Uint8Array);
  assert.equal(sha256(artifact.bytes), result.outputs.evidence.digest);
  const evidence: unknown = JSON.parse(Buffer.from(artifact.bytes).toString("utf8"));
  assert.partialDeepStrictEqual(evidence, {
    check: "unit",
    candidateDigest: verification.inputs.candidate?.digest,
    requirementsDigest: verification.inputs.requirements?.digest,
    planDigest: verification.inputs.plan?.digest,
    exitCode: 0,
    tests: 1,
    passed: 1,
    skipped: 0,
  });
  for (const response of [
    await resumeRun(fixture, started.runId),
    await statusRun(fixture, started.runId),
  ]) {
    assert.deepEqual(verificationReceipt(response.output), { result, successor });
  }
  assert.deepEqual(deliveryEntryRows(fixture), dispatches);
  assert.equal(readFileSync(join(fixture.project, exportPath), "utf8"), userSource);
});

test("an escalation between queuing and execution holds Verify and preserves its invocation", async (t) => {
  const { fixture, started } = await queueVerify(t, "verify-policy-blocked");
  const original = deliveryEntryRows(fixture);
  const decision = runCli(fixture, started.runId, [
    "decide",
    "--task",
    "1.1",
    "--kind",
    "escalate",
    "--reason",
    "Hold pre-review verification",
  ]);
  assert.equal(decision.status, 0, decision.stderr);
  const { command, preload } = checkFlags("fixture-pass");
  const held = runCli(fixture, started.runId, command, preload);
  assert.equal(held.status, 0, held.stderr);
  const output: unknown = JSON.parse(held.stdout);
  assert.ok(isRecord(output));
  assert.equal(output.transition, "blocked");
  assert.equal(Object.hasOwn(output, "verifyRetry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), original);
});

test("a check failure exhausts the retry allowance without queuing Review", async (t) => {
  const { fixture, started } = await queueVerify(t, "verify-check-failed");
  const original = deliveryEntryRows(fixture);
  const unavailable = checkFlags("fixture-unavailable");
  const refused = runCli(fixture, started.runId, unavailable.command, unavailable.preload);
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr.trim(), "Fixture Docker profile is unavailable");
  assert.equal(
    Object.hasOwn((await statusRun(fixture, started.runId)).output, "verifyRetry"),
    false,
  );
  const { command, preload } = checkFlags("fixture-fail");
  for (const expected of ["failed", "blocked", "blocked"]) {
    const response = runCli(fixture, started.runId, command, preload);
    assert.equal(response.status, 0, response.stderr);
    const value: unknown = JSON.parse(response.stdout);
    assert.ok(isRecord(value));
    assert.equal(value.transition, expected);
    assert.equal(Object.hasOwn(value, "deliveryVerification"), false);
  }
  const { output } = await statusRun(fixture, started.runId);
  assert.ok("verifyRetry" in output);
  assert.ok(isRecord(output.verifyRetry) && Array.isArray(output.verifyRetry.failures));
  assert.equal(output.verifyRetry.failures.length, 2);
  assert.equal(output.verifyRetry.attemptsRemaining, 0);
  assert.deepEqual(deliveryEntryRows(fixture), original);
});

test("only the complete passing TAP summary can satisfy the named fixture check", () => {
  const pass = "# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n";
  assert.equal(observedFixturePass(pass), true);
  assert.equal(observedFixturePass(pass.replace("# tests 1", "# tests 0")), false);
  assert.equal(observedFixturePass(pass.replace("# skipped 0", "# skipped 1")), false);
  assert.equal(observedFixturePass(pass.replace("# fail 0", "# fail 1")), false);
});
