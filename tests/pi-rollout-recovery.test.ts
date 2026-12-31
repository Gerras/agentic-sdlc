import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../src/controller/intake/openspec.js";

const processTimeoutMs = 30_000;

/** Reopens only this test's disposable store in a fresh hidden process. */
function simulation(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "pi-rollout-recovery-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const entry = fileURLToPath(new URL("./fixtures/pi-rollout-process.js", import.meta.url));
  return (mode: string, expected = 0) => {
    const log = join(directory, `${mode}.log`);
    const output = openSync(log, "w");
    try {
      const child = spawnSync(process.execPath, [entry, directory, mode], {
        windowsHide: true,
        timeout: processTimeoutMs,
        stdio: ["ignore", output, output],
      });
      const text = readFileSync(log, "utf8");
      assert.equal(child.status, expected, text);
      if (expected !== 0) {
        return;
      }
      const value: unknown = JSON.parse(text);
      assert.ok(isRecord(value) && isRecord(value.outcome) && isRecord(value.outcome.result));
      assert.ok(Array.isArray(value.before) && Array.isArray(value.after));
      return { result: value.outcome.result, before: value.before, after: value.after };
    } finally {
      closeSync(output);
    }
  };
}

test("reopening B cannot consume A's identical outcome or repeat either continuation", (t) => {
  const run = simulation(t);
  run("waiting", 41);
  run("return", 42);
  const resumed = run("confirm");
  assert.ok(resumed);
  const { before, after, result } = resumed;
  assert.equal(before.length, 3);
  const [caller, first, second] = before;
  assert.ok(isRecord(caller) && isRecord(first) && isRecord(second));
  assert.ok(isRecord(caller.state) && isRecord(first.state) && isRecord(second.state));
  assert.ok(isRecord(first.state.outcome) && isRecord(second.state.outcome));
  assert.ok(isRecord(first.state.outcome.result) && isRecord(second.state.outcome.result));
  assert.ok(isRecord(first.input) && isRecord(second.input));
  assert.equal(caller.state.status, "waiting");
  assert.deepEqual(caller.state.on, [second.id]);
  assert.ok(isRecord(caller.state.checkpoint));
  assert.deepEqual(caller.state.checkpoint.judgments, [first.state.outcome.result]);
  assert.equal(caller.state.checkpoint.id, second.id);
  assert.equal(first.state.outcome.result.outcome, second.state.outcome.result.outcome);
  assert.deepEqual(first.input.watched, second.input.watched);
  assert.equal(first.owner, caller.id);
  assert.equal(second.owner, caller.id);
  assert.deepEqual(result.judgments, [first.state.outcome.result, second.state.outcome.result]);
  assert.equal(after.length, 3);
  const replay = run("replay");
  assert.deepEqual(replay?.result, result);
  assert.deepEqual(replay?.after, after);
});

test("restart at the second inner charge preserves the parent and run spend", (t) => {
  const run = simulation(t);
  run("nested", 43);
  const resumed = run("resume");
  assert.ok(resumed);
  const { before, after, result } = resumed;
  const [caller] = before;
  assert.ok(isRecord(caller) && isRecord(caller.state) && isRecord(caller.state.checkpoint));
  const { traversals } = caller.state.checkpoint;
  assert.ok(Array.isArray(traversals));
  assert.deepEqual(
    traversals.map((entry: unknown) => {
      assert.ok(isRecord(entry));
      return entry.activation;
    }),
    [1, 1, 2],
  );
  assert.deepEqual(result.traversals, traversals);
  assert.equal(result.status, "completed");
  assert.equal(after.length, 7);
  assert.deepEqual(run("replay")?.after, after);
});
