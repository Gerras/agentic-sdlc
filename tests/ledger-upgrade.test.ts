import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { canonicalStartRequest, captureStartInputs } from "../src/controller/runs/manifest.js";
import { change, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, tasksDocument } from "./fixtures/intake-export.js";
import { createRunFixture, resumeRun, runRows, startRun } from "./fixtures/run-cli.js";

test("the CLI replays and resumes a pre-Prisma ledger in place", async (t) => {
  const fixture = createRunFixture(t);
  fixture.stateDir = join(fixture.stateDir, "legacy #1 100% +");
  seedExisting(fixture.specRoot, tasksDocument(undefined));
  const target = { project: fixture.project, specRoot: fixture.specRoot, change };
  const { fingerprint } = await canonicalStartRequest(target);
  const { intake, manifest } = await captureStartInputs(target);
  const first = randomUUID();
  const latest = randomUUID();
  const ledgerId = randomUUID();
  // SQLite v1 accepts integers above the Int32 range. Both are safe JS integers.
  const sequence = 2 ** 31;
  const generation = sequence + 10;
  const completedResult = JSON.stringify({
    kind: "succeeded",
    observation: {
      status: intake.status,
      initialTaskIds: intake.initialTaskIds,
    },
  });
  mkdirSync(fixture.stateDir, { recursive: true });
  {
    using legacy = new DatabaseSync(join(fixture.stateDir, "runs.sqlite"));
    legacy.exec(readFileSync(join("tests", "fixtures", "run-ledger-v1.sql"), "utf8"));
    legacy.prepare("INSERT INTO run_store VALUES (1, ?)").run(ledgerId);
    const insert = legacy.prepare(`
      INSERT INTO runs (start_sequence, run_id, request_key, fingerprint, project, spec_root,
        change_id, intake_json, manifest_json, generation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const [offset, runId] of [first, latest].entries()) {
      insert.run(
        sequence + offset,
        runId,
        `v1-${offset}`,
        fingerprint,
        target.project,
        target.specRoot,
        change,
        JSON.stringify(intake),
        JSON.stringify(manifest),
        generation,
      );
    }
    const intent = legacy.prepare(
      "INSERT INTO initial_intents VALUES (?, ?, 'observe-intake', ?, ?)",
    );
    intent.run(first, `${first}:initial`, "pending", null);
    intent.run(latest, `${latest}:initial`, "succeeded", completedResult);
  }
  writeFixture(fixture.changeRoot, { "runs/.ledger": `${ledgerId}\n` });
  const before = runRows(fixture);

  const replay = await startRun(fixture, "v1-0");
  assert.equal(replay.runId, first);
  assert.partialDeepStrictEqual(replay.output, { manifestDigest: manifest.digest });
  assert.deepEqual(runRows(fixture), before);
  const result = await resumeRun(fixture, first);
  assert.equal(result.transition, "committed");
  assert.equal(result.invocationId, replay.invocationId);
  assert.equal(result.reportPath, replay.reportPath);
  const [resumed, preserved] = runRows(fixture);
  assert.partialDeepStrictEqual(resumed, {
    run_id: first,
    start_sequence: sequence,
    generation: generation + 1,
    status: "succeeded",
    manifest_json: JSON.stringify(manifest),
  });
  assert.deepEqual(preserved, before[1]);
  assert.equal(readFileSync(join(fixture.changeRoot, "runs", ".ledger"), "utf8"), `${ledgerId}\n`);
  const index = readFileSync(join(fixture.changeRoot, "verification.md"), "utf8");
  assert.ok(index.includes(`**Latest run** [${latest}]`));
  for (const [offset, runId] of [first, latest].entries()) {
    assert.ok(index.includes(`(runs/${runId}/verification.md)`));
    const report = readFileSync(join(fixture.changeRoot, "runs", runId, "verification.md"), "utf8");
    assert.ok(report.includes(`# Run ${runId}`));
    assert.ok(report.includes(`Start sequence: ${sequence + offset}`));
    assert.ok(report.includes("Initial fixture dispatch: succeeded"));
  }
});
