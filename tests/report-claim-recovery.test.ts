import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { change, startCommand, stockSchema, writeFixture } from "./fixtures/intake-cli.js";
import { seedExisting, tasksDocument } from "./fixtures/intake-export.js";
import { createRunFixture, runRows, startRun } from "./fixtures/run-cli.js";

const foreignHistory = /another (?:run )?history|another history or author/i;
const request = ["--requirement", "Preserve blank cells and stored zero values."];

function startWithFault(
  context: TestContext,
  mode:
    | "fail"
    | "stop-before-commit"
    | "stop-after-commit"
    | "retry-promotion"
    | "foreign-during-promotion"
    | "retry-report",
  original = createRunFixture(context),
) {
  const alternate = { ...original, stateDir: join(dirname(original.stateDir), "alternate state") };
  writeFixture(original.specRoot, { "config.yaml": stockSchema });
  const [, [cli, ...args], { cwd, timeout }] = startCommand(
    original.project,
    ["--request-key", "original", ...request],
    change,
    original.stateDir,
  );
  assert.ok(cli);
  const preload = new URL("./fixtures/report-claim-fault.js", import.meta.url).href;
  const child = fork(cli, args, {
    cwd,
    timeout,
    execArgv: ["--import", preload],
    env: { ...process.env, TEST_REPORT_CLAIM: mode },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let error = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    error += chunk;
  });
  const closed = once(child, "close");
  return { child, closed, original, alternate, request, error: () => error };
}

async function hardStopStart(
  context: TestContext,
  mode: "stop-before-commit" | "stop-after-commit",
) {
  const fixture = startWithFault(context, mode);
  try {
    const [ready] = await Promise.race([once(fixture.child, "message"), fixture.closed]);
    assert.equal(ready, "start-interrupted", fixture.error());
  } finally {
    fixture.child.kill("SIGKILL");
    const [, signal] = await fixture.closed;
    assert.equal(signal, "SIGKILL", fixture.error());
  }
  return fixture;
}

function assertUnpublished(fixture: ReturnType<typeof createRunFixture>) {
  assert.ok(existsSync(join(fixture.changeRoot, "runs", ".ledger")));
  assert.equal(existsSync(join(fixture.changeRoot, "verification.md")), false);
}

test("another ledger can start after the original start rolls back", async (t) => {
  const fixture = startWithFault(t, "fail");
  const [code] = await fixture.closed;
  assert.equal(code, 1);
  assert.match(fixture.error(), /Injected initial intent failure/);
  assertUnpublished(fixture.original);
  assert.deepEqual(runRows(fixture.original), []);

  const started = await startRun(fixture.alternate, "alternate", fixture.request);
  assert.ok(readFileSync(started.reportPath, "utf8").includes(started.runId));
  assert.deepEqual(runRows(fixture.original), []);
  await assert.rejects(startRun(fixture.original, "original", fixture.request), foreignHistory);
});

test("a hard stop before commit leaves a provisional claim another ledger can recover", async (t) => {
  const fixture = await hardStopStart(t, "stop-before-commit");
  assertUnpublished(fixture.original);
  assert.deepEqual(runRows(fixture.original), []);
  const started = await startRun(fixture.alternate, "alternate", fixture.request);
  assert.equal(runRows(fixture.alternate)[0]?.run_id, started.runId);
});

test("a hard stop after commit keeps the original ledger's claim before publication", async (t) => {
  const fixture = await hardStopStart(t, "stop-after-commit");
  assertUnpublished(fixture.original);
  const claimPath = join(fixture.original.changeRoot, "runs", ".ledger");
  const tentative = readFileSync(claimPath, "utf8");
  const [committed] = runRows(fixture.original);
  assert.ok(committed);

  await assert.rejects(startRun(fixture.alternate, "alternate", fixture.request), foreignHistory);
  assert.deepEqual(runRows(fixture.alternate), []);
  assert.equal(readFileSync(claimPath, "utf8"), tentative);
  const restored = await startRun(fixture.original, "original", fixture.request);
  assert.equal(restored.runId, committed.run_id);
  assert.match(readFileSync(claimPath, "utf8"), /^[\da-f-]{36}\n$/);
  assert.ok(readFileSync(restored.reportPath, "utf8").includes(restored.runId));
});

test("a provisional claim checks its recorded canonical ledger regardless of filename", async (t) => {
  const fixture = await hardStopStart(t, "stop-before-commit");
  const claimPath = join(fixture.original.changeRoot, "runs", ".ledger");
  const originalClaim = readFileSync(claimPath, "utf8");
  const claim: unknown = JSON.parse(originalClaim);
  assert.ok(claim && typeof claim === "object" && "databasePath" in claim);
  assert.ok(typeof claim.databasePath === "string");

  const renamed = join(fixture.original.stateDir, "custom ledger.sqlite");
  renameSync(claim.databasePath, renamed);
  const ledgerContents = readFileSync(renamed);
  await assert.rejects(
    startRun(fixture.alternate, "alternate", fixture.request),
    /Cannot reconcile/,
  );
  assert.equal(readFileSync(claimPath, "utf8"), originalClaim);
  assert.deepEqual(runRows(fixture.alternate), []);

  const otherDatabase = join(fixture.alternate.stateDir, "runs.sqlite");
  const incorrectClaim = JSON.stringify({ ...claim, databasePath: otherDatabase });
  writeFileSync(claimPath, incorrectClaim);
  await assert.rejects(
    startRun(fixture.alternate, "alternate", fixture.request),
    /Cannot reconcile/,
  );
  assert.equal(readFileSync(claimPath, "utf8"), incorrectClaim);
  assert.deepEqual(runRows(fixture.alternate), []);

  // A canonical locator can resolve to a custom filename through an external database link.
  writeFileSync(claimPath, JSON.stringify({ ...claim, databasePath: renamed }));
  const recovered = await startRun(fixture.alternate, "alternate", fixture.request);
  assert.equal(runRows(fixture.alternate)[0]?.run_id, recovered.runId);
  assert.deepEqual(readFileSync(renamed), ledgerContents);
});

test("report claim promotion tolerates transient Windows sharing failures", async (t) => {
  const fixture = startWithFault(t, "retry-promotion");
  const [code] = await fixture.closed;
  const errors = fixture.error();
  assert.equal(code, 0, errors);
  const injected = [...errors.matchAll(/Injected Windows sharing failure replacing \.ledger/g)];
  assert.equal(injected.length, process.platform === "win32" ? 2 : 0);
  const claim = readFileSync(join(fixture.original.changeRoot, "runs", ".ledger"), "utf8");
  assert.match(claim, /^[\da-f-]{36}\n$/);
  const [committed] = runRows(fixture.original);
  assert.ok(typeof committed?.run_id === "string");
  assert.ok(
    existsSync(join(fixture.original.changeRoot, "runs", committed.run_id, "verification.md")),
  );
});

test("claim promotion preserves a foreign marker that appears during a Windows retry", async (t) => {
  const fixture = startWithFault(t, "foreign-during-promotion");
  const [code] = await fixture.closed;
  assert.equal(runRows(fixture.original).length, 1);
  if (process.platform !== "win32") {
    assert.equal(code, 0, fixture.error());
    return;
  }

  assert.equal(code, 1);
  assert.match(fixture.error(), /Run .* is committed.*report claim changed during replacement/i);
  assertUnpublished(fixture.original);
  const marker = readFileSync(join(fixture.original.changeRoot, "runs", ".ledger"), "utf8");
  assert.equal(marker, "3e289c58-73c9-4fe3-a59e-59d95d7855aa\n");
});

test("verification index replacement tolerates transient Windows sharing failures", async (t) => {
  const original = createRunFixture(t);
  writeFixture(original.specRoot, { "config.yaml": stockSchema });
  const first = await startRun(original, "first", request);
  const fixture = startWithFault(t, "retry-report", original);
  const [code] = await fixture.closed;
  const errors = fixture.error();
  assert.equal(code, 0, errors);
  const injected = [
    ...errors.matchAll(/Injected Windows sharing failure replacing verification\.md/g),
  ];
  assert.equal(injected.length, process.platform === "win32" ? 2 : 0);

  const [, latest] = runRows(original);
  assert.ok(typeof latest?.run_id === "string");
  const index = readFileSync(join(original.changeRoot, "verification.md"), "utf8");
  assert.ok(index.includes(`**Latest run** [${latest.run_id}]`));
  assert.ok(index.includes(`[${first.runId}](runs/${first.runId}/verification.md)`));
  assert.ok(existsSync(first.reportPath));
});

test("different ledgers racing to start the same change commit only one run", async (t) => {
  const original = createRunFixture(t);
  const alternate = { ...original, stateDir: join(dirname(original.stateDir), "alternate state") };
  seedExisting(original.specRoot, tasksDocument(undefined));
  const contenders = await Promise.allSettled([
    startRun(original, "first"),
    startRun(alternate, "second"),
  ]);
  const rows = [...runRows(original), ...runRows(alternate)];
  assert.equal(rows.length, 1);
  for (const contender of contenders) {
    if (contender.status === "fulfilled") {
      assert.equal(contender.value.runId, rows[0]?.run_id);
    } else {
      assert.match(String(contender.reason), foreignHistory);
    }
  }
  assert.equal(contenders.filter(({ status }) => status === "fulfilled").length, 1);
});
