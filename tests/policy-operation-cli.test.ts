import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isRecord } from "../src/controller/intake/openspec.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";
import { createRunFixture, startRun } from "./fixtures/run-cli.js";

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const exec = promisify(execFile);
const first = "1.1";

function taskStatus(output: unknown) {
  assert.ok(isRecord(output) && isRecord(output.policy) && Array.isArray(output.policy.tasks));
  const tasks: unknown[] = output.policy.tasks;
  const task = tasks.find((item) => isRecord(item) && item.id === first);
  assert.ok(isRecord(task));
  return task;
}

test("the CLI replays a narrowed scope and requires matching operation details for approval", async (context) => {
  const fixture = createRunFixture(context);
  seedExisting(fixture.specRoot, tasksDocument({ [first]: taskOne, "1.2": taskTwo }, false));
  const run = await startRun(fixture, "privileged-operation");
  const runOptions = ["--run", run.runId, "--state-dir", fixture.stateDir];

  async function invoke(command: string, ...options: string[]) {
    const { stdout } = await exec(process.execPath, [cli, command, ...runOptions, ...options], {
      cwd: fixture.project,
      encoding: "utf8",
      timeout: 30_000,
    });
    return taskStatus(JSON.parse(stdout));
  }

  const task = ["--task", first];
  const expanded = await invoke("observe", ...task, "--scope", "migrations/export.sql");
  assert.ok(isRecord(expanded.approvalRequest));
  const narrowed = await invoke("observe", ...task, "--scope", "src/export.ts");
  assert.equal(narrowed.approvalRequest, undefined);
  assert.ok(isRecord(narrowed.prospectiveGrant));
  assert.equal(narrowed.risk, "high");

  const action = [...task, "--action", "privileged_command"];
  const generic = await invoke("observe", ...action);
  assert.equal(generic.awaitingOperation, true);
  assert.equal(generic.approvalRequest, undefined);
  assert.equal(generic.prospectiveGrant, undefined);
  await assert.rejects(
    invoke("observe", ...action, "--operation", "publish --preview"),
    /--destination/,
  );

  const details = { operation: "publish --preview", destination: "dev/export" };
  const operation = [...action, "--operation", details.operation];
  const request = await invoke("observe", ...operation, "--destination", details.destination);
  assert.ok(isRecord(request.approvalRequest) && typeof request.approvalRequest.key === "string");
  assert.deepEqual(request.approvalRequest.details, details);
  const approval = [...task, "--kind", "approve", "--request-key", request.approvalRequest.key];
  const approved = await invoke("decide", ...approval);
  assert.ok(isRecord(approved.prospectiveGrant));
  assert.deepEqual(approved.prospectiveGrant.details, details);
  assert.deepEqual(await invoke("status"), approved);

  const changed = await invoke("observe", ...operation, "--destination", "prod/export");
  assert.ok(isRecord(changed.approvalRequest));
  assert.notEqual(changed.approvalRequest.key, request.approvalRequest.key);
  assert.equal(changed.prospectiveGrant, undefined);
  await assert.rejects(invoke("decide", ...approval), /current request key/);
  assert.deepEqual(await invoke("status"), changed);
});
