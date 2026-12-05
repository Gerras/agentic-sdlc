import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../src/controller/intake/openspec.js";
import { readStageMessage } from "../../src/controller/workflow/messages.js";
import { fixture as gitFixture } from "./git-candidate.js";
import { change, writeFixture } from "./intake-cli.js";
import { deliveryEntryRows, resumeRun, runRows, startRun } from "./run-cli.js";
import type { RunFixture } from "./run-plan.js";

const cli = fileURLToPath(new URL("../../src/cli/index.js", import.meta.url));
export const exportPath = "src/export.ts";
export const baseSource =
  'export function formatQuantity(quantity?: number): string {\n  return "";\n}\n';
const candidateSource = baseSource.replace('return "";', "return String(quantity ?? 0);");
const cliTimeoutMs = 30_000;

/** Controls the fixture checkout, Git inputs and external ledger directory. */
type ImplementFixtureOptions = {
  stateDirectoryName?: string;
  risk?: "low" | "medium";
  source?: string;
  tasks?: string;
  normalizeCrLf?: boolean;
  normalizeTaskCrLf?: boolean;
  checkoutTasks?: string;
  checkoutSource?: string;
  checkoutExecutable?: boolean;
};

/** Runs the compiled CLI with the supplied arguments against the current test ledger. */
export function runCli(
  fixture: RunFixture,
  runId: string,
  command: string[],
  nodeArgs: string[] = [],
) {
  const [name, ...args] = command;
  assert.ok(name);
  const result = spawnSync(
    process.execPath,
    [...nodeArgs, cli, name, "--run", runId, "--state-dir", fixture.stateDir, ...args],
    { cwd: dirname(fixture.project), encoding: "utf8", timeout: cliTimeoutMs },
  );
  assert.ifError(result.error);
  return result;
}

/** Hashes fixture and ledger bytes independently of the production artifact writer. */
export function sha256(bytes: string | Uint8Array) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/** Starts a fresh Git-backed run and commits intake and Plan in separate CLI processes. */
export async function queueImplement(
  t: TestContext,
  key: string,
  options: ImplementFixtureOptions = {},
) {
  const { project, git, init, commit } = gitFixture(t);
  init();
  const specRoot = join(project, "openspec");
  const changeRoot = join(specRoot, "changes", change);
  const tasksPath = `openspec/changes/${change}/tasks.md`;
  const eolPaths: string[] = [];
  if (options.normalizeCrLf) {
    eolPaths.push(exportPath);
  }
  if (options.normalizeTaskCrLf) {
    eolPaths.push(tasksPath);
  }
  writeFixture(project, {
    [exportPath]: options.source ?? baseSource,
    ...(options.risk === undefined
      ? {}
      : {
          "openspec/harness.json": JSON.stringify({
            checks: ["unit"],
            riskPolicy: { tasks: { "1.1": options.risk } },
          }),
        }),
    ...(eolPaths.length > 0
      ? { ".gitattributes": eolPaths.map((path) => `${path} text eol=crlf\n`).join("") }
      : {}),
  });
  if (options.tasks !== undefined) {
    writeFixture(changeRoot, { "tasks.md": options.tasks });
  }
  git("add", ".");
  const revision = commit();
  for (const path of eolPaths) {
    unlinkSync(join(project, path));
    git("checkout-index", "--force", "--index", "--", path);
  }
  if (options.checkoutTasks !== undefined) {
    writeFixture(changeRoot, { "tasks.md": options.checkoutTasks });
  }
  if (options.checkoutSource !== undefined) {
    writeFixture(project, { [exportPath]: options.checkoutSource });
  }
  if (options.checkoutExecutable) {
    git("config", "--local", "core.filemode", "false");
    git("update-index", "--chmod=+x", "--", exportPath);
  }
  const fixture = {
    project,
    specRoot,
    changeRoot,
    stateDir: join(dirname(project), options.stateDirectoryName ?? "harness state"),
  };
  const started = await startRun(fixture, key);
  assert.equal(started.dispatchStatus, "pending");
  const [row] = runRows(fixture);
  assert.ok(typeof row?.manifest_json === "string");
  const manifest: unknown = JSON.parse(row.manifest_json);
  assert.ok(isRecord(manifest) && isRecord(manifest.base));
  assert.equal(manifest.base.revision, revision);
  assert.equal(typeof manifest.base.digest, "string");

  const intake = await resumeRun(fixture, started.runId);
  assert.equal(intake.transition, "committed");
  assert.equal(Object.hasOwn(intake.output, "deliveryPlan"), false);
  const planned = await resumeRun(fixture, started.runId);
  assert.equal(planned.transition, "committed");
  assert.ok("deliveryPlan" in planned.output && isRecord(planned.output.deliveryPlan));
  const planReceipt = planned.output.deliveryPlan;
  const plan = readStageMessage(planReceipt.result);
  const implement = readStageMessage(planReceipt.successor);
  assert.ok(plan.message === "result" && plan.outputs.plan);
  assert.equal(implement.message, "invoke");
  assert.equal(implement.nodeId, "implement");
  assert.deepEqual(implement.inputs.plan, plan.outputs.plan);
  assert.equal(Object.hasOwn(planned.output, "deliveryImplementation"), false);
  return {
    fixture,
    git,
    commit,
    started,
    revision,
    baseDigest: manifest.base.digest,
    capturedBase: manifest.base,
    planReceipt,
    implement,
  };
}

/** Reads the committed artifact and dispatch rows so repeat commands can be checked for writes. */
export function checkpointRows(fixture: RunFixture) {
  using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"), { readOnly: true });
  return {
    results: database
      .prepare(`
        SELECT result.run_id, result.attempt_id, result.result_json, result.artifact_digest
        FROM workflow_stage_results AS result
        JOIN workflow_dispatch_intents AS dispatch USING (run_id, attempt_id)
        WHERE dispatch.node_id = 'implement'
      `)
      .all(),
    artifacts: database
      .prepare("SELECT digest, bytes FROM workflow_artifacts ORDER BY digest")
      .all(),
    dispatches: deliveryEntryRows(fixture),
  };
}

/** Extracts the same typed receipt from successful, resumed and status responses. */
export function implementationReceipt(output: unknown) {
  assert.ok(isRecord(output) && isRecord(output.deliveryImplementation));
  const { result, successor } = output.deliveryImplementation;
  return { result: readStageMessage(result), successor: readStageMessage(successor) };
}

/** Verifies one durable Implement result is responsible for one Verify invocation. */
export function assertCheckpoint(
  queued: Awaited<ReturnType<typeof queueImplement>>,
  output: unknown,
) {
  const { fixture, started, implement, revision, baseDigest } = queued;
  const checkpoint = checkpointRows(fixture);
  const { result, successor } = implementationReceipt(output);
  assert.equal(result.message, "result");
  assert.partialDeepStrictEqual(result, {
    runId: started.runId,
    nodeId: "implement",
    attemptId: implement.attemptId,
    outcome: "implemented",
  });
  const candidate = result.outputs.candidate;
  assert.equal(candidate?.type, "candidate@1");
  assert.deepEqual(Object.keys(result.outputs), ["candidate"]);
  const [resultRow] = checkpoint.results;
  assert.equal(checkpoint.results.length, 1);
  assert.ok(typeof resultRow?.result_json === "string");
  assert.equal(resultRow.run_id, started.runId);
  assert.equal(resultRow.attempt_id, implement.attemptId);
  assert.equal(resultRow.artifact_digest, candidate.digest);
  const storedResult: unknown = JSON.parse(resultRow.result_json);
  assert.deepEqual(readStageMessage(storedResult), result);

  assert.equal(checkpoint.artifacts.length, 2);
  const artifact = checkpoint.artifacts.find(({ digest }) => digest === candidate.digest);
  assert.ok(artifact?.bytes instanceof Uint8Array);
  assert.equal(sha256(artifact.bytes), candidate.digest);
  const payload: unknown = JSON.parse(Buffer.from(artifact.bytes).toString("utf8"));
  assert.deepEqual(payload, {
    baseRevision: revision,
    baseDigest,
    planDigest: implement.inputs.plan?.digest,
    edits: [{ path: exportPath, beforeDigest: sha256(baseSource), contents: candidateSource }],
  });

  assert.equal(successor.message, "invoke");
  assert.partialDeepStrictEqual(successor, { runId: started.runId, nodeId: "verify" });
  assert.notEqual(successor.attemptId, implement.attemptId);
  assert.deepEqual({ ...successor.inputs }, { ...implement.inputs, candidate });
  assert.equal(checkpoint.dispatches.length, 3);
  const verifyRows = checkpoint.dispatches.filter(({ node_id }) => node_id === "verify");
  const [verify] = verifyRows;
  assert.equal(verifyRows.length, 1);
  assert.ok(typeof verify?.invocation_json === "string");
  assert.equal(verify.run_id, started.runId);
  assert.equal(verify.entry_id, null);
  assert.equal(verify.cause_invocation_id, implement.attemptId);
  assert.equal(verify.attempt_id, successor.attemptId);
  const storedInvocation: unknown = JSON.parse(verify.invocation_json);
  assert.deepEqual(readStageMessage(storedInvocation), successor);
  return checkpoint;
}
