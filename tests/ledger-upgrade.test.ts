import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createFixtureRoleAdapter } from "../src/adapters/fixture-role-adapter.js";
import { canonicalStartRequest, captureStartInputs } from "../src/controller/runs/manifest.js";
import { digestRecord } from "../src/controller/runs/manifest-digest.js";
import { resumeRun as resumeWithAdapter } from "../src/controller/runs/resume-run.js";
import { RunStore } from "../src/store/run-store.js";
import { change, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, tasksDocument } from "./fixtures/intake-export.js";
import { createRunFixture, resumeRun, runRows, startRun } from "./fixtures/run-cli.js";

test("the CLI replays and resumes after upgrading the pre-Prisma SQLite layout", async (t) => {
  const fixture = createRunFixture(t);
  fixture.stateDir = join(fixture.stateDir, "legacy #1 100% +");
  seedExisting(fixture.specRoot, tasksDocument(undefined));
  const target = { project: fixture.project, specRoot: fixture.specRoot, change };
  const { fingerprint } = await canonicalStartRequest(target);
  const { intake, manifest: captured } = await captureStartInputs(target);
  // Exercise the old SQLite layout with a current graph pin and no sealed risk rules.
  const { digest: _digest, policy, ...inputs } = captured;
  const { riskPolicy: _risk, ...oldPolicy } = policy;
  const legacy = { ...inputs, policy: oldPolicy };
  const manifest = { ...legacy, digest: digestRecord(legacy) };
  const first = randomUUID();
  const latest = randomUUID();
  const ledgerId = randomUUID();
  // SQLite v1 accepts integers above the Int32 range. Both are safe JS integers.
  const sequence = 2 ** 31;
  const generation = sequence + 10;
  const oldProcess = spawnSync(process.execPath, ["-e", ""], {
    timeout: 10_000,
    windowsHide: true,
  });
  assert.ifError(oldProcess.error);
  assert.equal(oldProcess.status, 0);
  const oldLease = {
    runId: first,
    ownerId: randomUUID(),
    ownerPid: oldProcess.pid,
    generation,
  };
  const databasePath = join(fixture.stateDir, "runs.sqlite");
  const completedResult = JSON.stringify({
    kind: "succeeded",
    observation: {
      status: intake.status,
      initialTaskIds: intake.initialTaskIds,
    },
  });
  mkdirSync(fixture.stateDir, { recursive: true });
  {
    using legacy = new DatabaseSync(databasePath);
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
    legacy
      .prepare("UPDATE runs SET owner_id = ?, owner_pid = ? WHERE run_id = ?")
      .run(oldLease.ownerId, oldLease.ownerPid, first);
    const intent = legacy.prepare(
      "INSERT INTO initial_intents VALUES (?, ?, 'observe-intake', ?, ?)",
    );
    intent.run(first, `${first}:initial`, "pending", null);
    intent.run(latest, `${latest}:initial`, "succeeded", completedResult);
  }
  writeFixture(fixture.changeRoot, { "runs/.ledger": `${ledgerId}\n` });
  const before = runRows(fixture);
  const assertSchemaVersion = (userVersion: number) => {
    using database = new DatabaseSync(databasePath, { readOnly: true });
    assert.partialDeepStrictEqual(database.prepare("PRAGMA user_version").get(), {
      user_version: userVersion,
    });
  };
  assert.partialDeepStrictEqual(before[0], {
    owner_id: oldLease.ownerId,
    owner_pid: oldLease.ownerPid,
    status: "pending",
  });
  assert.equal(await RunStore.hasCommittedRun(realpathSync(databasePath), ledgerId, target), true);
  assertSchemaVersion(1);

  const replay = await startRun(fixture, "v1-0");
  assert.equal(replay.runId, first);
  assert.partialDeepStrictEqual(replay.output, {
    manifestDigest: manifest.digest,
    policy: { policyPinned: false, eligibleTaskIds: [] },
  });
  assert.deepEqual(runRows(fixture), before);
  assertSchemaVersion(5);
  const upgraded = await RunStore.open(databasePath);
  try {
    const pending = await upgraded.findRun(first);
    assert.ok(pending);
    assert.deepEqual(pending.lease, oldLease);
    assert.equal(upgraded.ledgerId, ledgerId);
    assert.deepEqual(
      (await upgraded.listRuns(target)).map(({ policyEvents }) => policyEvents),
      [[], []],
    );
    const adapter = createFixtureRoleAdapter();
    let inspectedTakeover = false;
    const result = await resumeWithAdapter(first, fixture.stateDir, {
      async invoke(input, signal) {
        const acquired = await upgraded.findRun(first);
        assert.ok(acquired?.lease);
        assert.equal(acquired.lease.generation, generation + 1);
        assert.notEqual(acquired.lease.ownerId, oldLease.ownerId);
        assert.deepEqual(acquired.intent, pending.intent);
        assert.equal(await upgraded.release(oldLease), false);
        assert.equal(
          await upgraded.complete(oldLease, { status: "failed", resultJson: "{}" }),
          false,
        );
        assert.deepEqual(await upgraded.findRun(first), acquired);
        inspectedTakeover = true;
        return adapter.invoke(input, signal);
      },
    });
    assert.equal(inspectedTakeover, true);
    assert.equal(result.transition, "committed");
    assert.equal(result.invocationId, replay.invocationId);
    assert.equal(result.reportPath, replay.reportPath);
  } finally {
    await upgraded.close();
  }
  const [resumed, preserved] = runRows(fixture);
  assert.partialDeepStrictEqual(resumed, {
    run_id: first,
    start_sequence: sequence,
    generation: generation + 1,
    status: "succeeded",
    manifest_json: JSON.stringify(manifest),
  });
  assert.deepEqual(preserved, before[1]);
  const finished = await resumeRun(fixture, first);
  assert.equal(finished.transition, "finished");
  assert.deepEqual(runRows(fixture), [resumed, preserved]);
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
