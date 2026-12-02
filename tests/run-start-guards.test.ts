import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { digestRecord } from "../src/controller/runs/manifest-digest.js";
import { snapshot, stockSchema, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, tasksDocument } from "./fixtures/intake-export.js";
import {
  authoredSnapshot,
  createRunFixture,
  resumeRun,
  runRows,
  startRun,
} from "./fixtures/run-cli.js";

test("an authored verification index blocks the first run and preserves the change", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, tasksDocument(undefined));
  writeFixture(fixture.changeRoot, { "verification.md": "# Authored verification evidence\n" });
  const original = snapshot(fixture.project);

  await assert.rejects(
    startRun(fixture, "authored-index"),
    /verification\.md.*another history or author/i,
  );
  assert.deepEqual(runRows(fixture), []);
  assert.deepEqual(snapshot(fixture.project), original);
});

test("a second state directory cannot admit its own run over an existing history", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, tasksDocument(undefined));
  const first = await startRun(fixture, "first-ledger");
  const original = snapshot(fixture.project);
  const committed = runRows(fixture);

  const alternate = { ...fixture, stateDir: join(dirname(fixture.stateDir), "another state") };
  const foreignLedger = /another (?:history|ledger)|different (?:state|ledger)|state directory/i;
  await assert.rejects(startRun(alternate, "second-ledger"), foreignLedger);
  assert.deepEqual(runRows(alternate), []);
  assert.deepEqual(runRows(fixture), committed);
  assert.deepEqual(snapshot(fixture.project), original);

  const index = join(fixture.changeRoot, "verification.md");
  unlinkSync(index);
  const withoutIndex = snapshot(fixture.project);
  await assert.rejects(startRun(alternate, "second-ledger"), foreignLedger);
  assert.deepEqual(runRows(alternate), []);
  assert.deepEqual(runRows(fixture), committed);
  assert.deepEqual(snapshot(fixture.project), withoutIndex);
  assert.equal((await startRun(fixture, "first-ledger")).runId, first.runId);
  assert.deepEqual(snapshot(fixture.project), original);
});

test("rejects a mismatched new-change base before publishing and admits a corrected request", async (t) => {
  const fixture = createRunFixture(t);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const requirement = "Preserve blank cells and stored zero values.";
  const request = ["--requirement", requirement];

  await assert.rejects(
    startRun(fixture, "wrong-revision", [...request, "--revision", "mismatched-base"]),
    /requested revision differs from the base for the new change/i,
  );
  assert.equal(existsSync(fixture.changeRoot), false);
  assert.deepEqual(runRows(fixture), []);

  const corrected = await startRun(fixture, "corrected-key", request);
  assert.ok(readFileSync(join(fixture.changeRoot, "README.md"), "utf8").includes(requirement));
  const rows = runRows(fixture);
  assert.equal(rows.length, 1);
  assert.partialDeepStrictEqual(rows[0], { run_id: corrected.runId, request_key: "corrected-key" });
});

test("an identical creation with a fresh key reuses the change and replay repairs both reports", async (t) => {
  const fixture = createRunFixture(t);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const request = ["--requirement", "Keep missing quantities blank.", "--workflow", "delivery"];
  const first = await startRun(fixture, "first-run", request);
  const authored = authoredSnapshot(fixture);

  const second = await startRun(fixture, "second-run", request);
  assert.notEqual(second.runId, first.runId);
  assert.notEqual(second.reportPath, first.reportPath);
  assert.deepEqual(authoredSnapshot(fixture), authored);
  const rows = runRows(fixture);
  assert.deepEqual(
    rows.map((row) => row.run_id),
    [first.runId, second.runId],
  );

  const before = snapshot(fixture.project);
  const index = join(fixture.changeRoot, "verification.md");
  assert.ok(readFileSync(index, "utf8").includes(`**Latest run** [${second.runId}]`));
  unlinkSync(index);
  unlinkSync(first.reportPath);
  const replay = await startRun(fixture, "first-run", request);
  assert.equal(replay.runId, first.runId);
  assert.equal(replay.reportPath, first.reportPath);
  assert.deepEqual(runRows(fixture), rows);
  assert.deepEqual(snapshot(fixture.project), before);
});

test("the CLI rejects unsupported sealed workflow pins before replay or dispatch", async (t) => {
  const fixture = createRunFixture(t);
  seedExisting(fixture.specRoot, tasksDocument(undefined));
  const requestKey = "sealed-workflow";
  const started = await startRun(fixture, requestKey);
  const [row] = runRows(fixture);
  assert.ok(row && typeof row.manifest_json === "string");
  assert.partialDeepStrictEqual(row, {
    invocation_id: started.invocationId,
    status: "pending",
    generation: 0,
  });
  const manifest: unknown = JSON.parse(row.manifest_json);
  assert.ok(isRecord(manifest));
  const { digest: _digest, workflow, ...inputs } = manifest;
  assert.ok(isRecord(workflow) && isRecord(workflow.graph));
  assert.equal(workflow.graph.version, 2);

  unlinkSync(started.reportPath);
  const before = snapshot(fixture.project);
  const unsupported = {
    ...inputs,
    workflow: { ...workflow, graph: { ...workflow.graph, version: 1 } },
  };
  for (const [payload, message] of [
    [unsupported, /workflow.*version 1/iu],
    [inputs, /workflow pin/iu],
  ] as const) {
    const manifestJson = JSON.stringify({ ...payload, digest: digestRecord(payload) });
    {
      using database = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"));
      database
        .prepare("UPDATE runs SET manifest_json = ? WHERE run_id = ?")
        .run(manifestJson, started.runId);
    }
    const pending = runRows(fixture);
    assert.equal(pending.length, 1);
    assert.deepEqual({ ...pending[0] }, { ...row, manifest_json: manifestJson });
    await assert.rejects(startRun(fixture, requestKey), message);
    assert.deepEqual(runRows(fixture), pending);
    assert.deepEqual(snapshot(fixture.project), before);

    await assert.rejects(resumeRun(fixture, started.runId), message);
    assert.deepEqual(runRows(fixture), pending);
    assert.deepEqual(snapshot(fixture.project), before);
    assert.ok(!readdirSync(fixture.stateDir).some((name) => name.endsWith(".writer-lock")));
  }
});
