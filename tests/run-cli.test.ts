import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { change, stockSchema, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./fixtures/intake-export.js";
import {
  authoredSnapshot,
  createRunFixture,
  deliveryEntryRows,
  resumeRun,
  runRows,
  startRun,
  startWithoutReply,
} from "./fixtures/run-cli.js";

test("concurrent new requirements share one run and a fresh CLI can recover a discarded reply", async (context) => {
  const fixture = createRunFixture(context);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const requirement = "Keep stored zero and missing values distinct.";
  const originalArgs = ["--requirement", requirement, "--workflow", "delivery"];
  const requestKey = "lost-start-reply";

  const [, competing] = await Promise.all([
    startWithoutReply(fixture, requestKey, originalArgs),
    startRun(fixture, requestKey, originalArgs),
  ]);
  const committed = runRows(fixture);
  assert.equal(committed.length, 1);
  assert.partialDeepStrictEqual(committed[0], {
    run_id: competing.runId,
    request_key: requestKey,
    invocation_id: competing.invocationId,
    status: "pending",
    generation: 0,
    result_json: null,
  });
  assert.deepEqual(readdirSync(join(fixture.specRoot, "changes")), [change]);
  assert.ok(readFileSync(join(fixture.changeRoot, "README.md"), "utf8").includes(requirement));
  const authored = authoredSnapshot(fixture);

  const replayed = await startRun(fixture, requestKey, originalArgs);
  assert.equal(replayed.runId, competing.runId);
  assert.equal(replayed.reportPath, competing.reportPath);
  assert.equal(replayed.invocationId, competing.invocationId);
  assert.equal(replayed.dispatchStatus, "pending");
  assert.partialDeepStrictEqual(replayed.output, { requestKey, status: "planning_required" });
  assert.ok(readFileSync(replayed.reportPath, "utf8").includes(replayed.runId));

  for (const changed of [
    ["--requirement", "Replace the original requirement."],
    [...originalArgs, "--revision", "changed"],
    ["--requirement", requirement, "--workflow", "alternate"],
  ]) {
    await assert.rejects(startRun(fixture, requestKey, changed), /request key.*different inputs/i);
  }

  assert.deepEqual(runRows(fixture), committed);
  assert.deepEqual(authoredSnapshot(fixture), authored);
});

test("replay and concurrent resume use the pinned intake while report order follows committed starts", async (context) => {
  const fixture = createRunFixture(context);
  const mappings = { "1.1": taskOne, "1.2": taskTwo };
  seedExisting(fixture.specRoot, tasksDocument(mappings, false));
  const original = authoredSnapshot(fixture);
  await startWithoutReply(fixture, "run-a");
  const [pinned] = runRows(fixture);
  assert.ok(pinned && typeof pinned.manifest_json === "string");
  const first = await startRun(fixture, "run-a");
  assert.equal(first.runId, pinned.run_id);
  assert.equal(first.invocationId, pinned.invocation_id);
  assert.equal(first.reportPath, join(fixture.changeRoot, "runs", first.runId, "verification.md"));
  assert.partialDeepStrictEqual(first.output, { status: "ready", initialTaskIds: ["1.1"] });
  assert.deepEqual(authoredSnapshot(fixture), original);

  writeFixture(fixture.changeRoot, {
    "design.md": "## Decisions\n\nPreserve the row formatter and label empty cells.\n",
    "tasks.md": tasksDocument(mappings, true),
  });
  const revised = authoredSnapshot(fixture);
  const second = await startRun(fixture, "run-b");
  assert.notEqual(second.runId, first.runId);
  assert.partialDeepStrictEqual(second.output, { status: "ready", initialTaskIds: [] });

  const replayed = await startRun(fixture, "run-a");
  assert.equal(replayed.runId, first.runId);
  assert.equal(replayed.reportPath, first.reportPath);
  assert.equal(replayed.invocationId, first.invocationId);
  assert.ok("manifestDigest" in first.output && typeof first.output.manifestDigest === "string");
  assert.partialDeepStrictEqual(replayed.output, {
    status: "ready",
    initialTaskIds: ["1.1"],
    manifestDigest: first.output.manifestDigest,
  });
  assert.equal(runRows(fixture)[0]?.manifest_json, pinned.manifest_json);

  const resumes = await Promise.all([
    resumeRun(fixture, first.runId),
    resumeRun(fixture, first.runId),
  ]);
  const transitions = resumes.map((resume) => resume.transition);
  const dispatches = deliveryEntryRows(fixture);
  assert.equal(dispatches.filter(({ node_id }) => node_id === "plan").length, 1);
  const plansCommitted = dispatches.filter(({ node_id }) => node_id === "implement").length;
  assert.ok(plansCommitted <= 1);
  // A peer that opens the run after intake commits can advance the queued Plan.
  const stagesCommitted = 1 + plansCommitted;
  assert.equal(
    transitions.filter((transition) => transition === "committed").length,
    stagesCommitted,
  );
  for (const resume of resumes) {
    assert.equal(resume.runId, first.runId);
    assert.equal(resume.reportPath, first.reportPath);
    assert.equal(resume.invocationId, first.invocationId);
  }

  const rows = runRows(fixture);
  assert.equal(rows.length, 2);
  const [completed, latest] = rows;
  assert.ok(completed && latest);
  assert.partialDeepStrictEqual(completed, {
    run_id: first.runId,
    generation: stagesCommitted,
    owner_id: null,
    owner_pid: null,
    manifest_json: pinned.manifest_json,
    status: "succeeded",
  });
  assert.ok(typeof completed.result_json === "string");
  const observed: unknown = JSON.parse(completed.result_json);
  assert.partialDeepStrictEqual(observed, {
    observation: { status: "ready", initialTaskIds: ["1.1"] },
  });
  assert.partialDeepStrictEqual(latest, { run_id: second.runId, generation: 0, status: "pending" });
  assert.notEqual(latest.manifest_json, pinned.manifest_json);

  const index = readFileSync(join(fixture.changeRoot, "verification.md"), "utf8");
  assert.ok(index.includes(`**Latest run** [${second.runId}]`));
  const [, history] = index.split("## History");
  assert.equal(
    history?.trim(),
    [second, first].map(({ runId }) => `- [${runId}](runs/${runId}/verification.md)`).join("\n"),
  );
  assert.match(readFileSync(first.reportPath, "utf8"), /Initial fixture dispatch: succeeded/);
  assert.match(readFileSync(second.reportPath, "utf8"), /Initial fixture dispatch: pending/);
  assert.deepEqual(authoredSnapshot(fixture), revised);

  const withoutInitialTasks = await resumeRun(fixture, second.runId);
  assert.equal(withoutInitialTasks.dispatchStatus, "succeeded");
  assert.equal(Object.hasOwn(withoutInitialTasks.output, "deliveryEntry"), false);
  assert.deepEqual(deliveryEntryRows(fixture), dispatches);
});

test("start and resume reject a ledger moved into the project even through a linked state directory", async (context) => {
  const fixture = createRunFixture(context);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const request = ["--requirement", "Observe intake."];
  const started = await startRun(fixture, "inside-project", request);
  const committed = runRows(fixture);
  const report = readFileSync(started.reportPath, "utf8");

  const inside = join(fixture.project, "moved state");
  const alias = join(dirname(fixture.project), "linked state");
  renameSync(fixture.stateDir, inside);
  symlinkSync(inside, alias, "junction");
  const outsideProject = /state directory outside the target project/i;
  const invalidPaths = [inside, alias];
  if (process.platform !== "win32") {
    // An unprivileged Windows process can make a directory junction but may not make file links.
    const fileAlias = join(dirname(fixture.project), "linked database");
    mkdirSync(fileAlias);
    symlinkSync(join(inside, "runs.sqlite"), join(fileAlias, "runs.sqlite"));
    invalidPaths.push(fileAlias);

    const danglingAlias = join(dirname(fixture.project), "dangling database");
    const missing = join(fixture.project, "missing ledger.sqlite");
    mkdirSync(danglingAlias);
    symlinkSync(missing, join(danglingAlias, "runs.sqlite"));
    const invalid = { ...fixture, stateDir: danglingAlias };
    const missingLedger = /ENOENT.*runs\.sqlite/i;
    await assert.rejects(startRun(invalid, "inside-project", request), missingLedger);
    await assert.rejects(resumeRun(invalid, started.runId), missingLedger);
    assert.equal(existsSync(missing), false);
  }
  for (const stateDir of invalidPaths) {
    const originalFiles = readdirSync(stateDir);
    const invalid = { ...fixture, stateDir };
    await assert.rejects(startRun(invalid, "inside-project", request), outsideProject);
    await assert.rejects(resumeRun(invalid, started.runId), outsideProject);
    assert.deepEqual(runRows(invalid), committed);
    assert.equal(readFileSync(started.reportPath, "utf8"), report);
    assert.deepEqual(readdirSync(stateDir), originalFiles);
  }

  renameSync(inside, fixture.stateDir);
  assert.equal((await resumeRun(fixture, started.runId)).transition, "committed");
});
