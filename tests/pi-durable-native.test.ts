import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const probe = fileURLToPath(new URL("./fixtures/pi-durable-probe.js", import.meta.url));
const timeoutMs = 30_000;

/** Invokes the real pinned native API in a separate process. */
async function run(db: string, mode: string, log: string, taskId?: string) {
  return execute(process.execPath, [probe, db, mode, log, ...(taskId ? [taskId] : [])], {
    timeout: timeoutMs,
  }).catch((error: unknown) => {
    assert.ok(error instanceof Error && "stdout" in error && "stderr" in error);
    return { stdout: String(error.stdout), stderr: String(error.stderr), interrupted: true };
  });
}

test("pinned Durable atomic child scheduling, replay gap and scoped signal wake are reproducible", async (context) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-native-probe-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const mode of ["kill-review", "kill-effect"] as const) {
    const db = join(dir, `${mode}.sqlite`);
    const log = join(dir, `${mode}.log`);
    const interrupted = await run(db, mode, log);
    assert.ok("interrupted" in interrupted, interrupted.stderr);
    const id = /parent (\d+)/u.exec(interrupted.stdout)?.[1];
    assert.ok(id);
    const first = await run(db, "resume", log);
    const second = await run(db, "resume", log);
    for (const result of [first, second]) {
      assert.ok(!("interrupted" in result), result.stderr);
      assert.match(result.stdout, /"charge":1,"successor":\d+/u);
      assert.match(result.stdout, /"status":"sleeping"/u);
    }
    const before = mode === "kill-review" ? "effect\n" : "effect\neffect\n";
    assert.equal(readFileSync(log, "utf8"), before);
    const signaled = await run(db, "signal", log, id);
    assert.match(signaled.stdout, /wrong delivered/u);
    assert.match(signaled.stdout, /right delivered/u);
    assert.match(signaled.stdout, /duplicate closed/u);
    await run(db, "resume", log);
    assert.equal(readFileSync(log, "utf8"), `${before}continuation yes\n`);
  }
});

test("default native SQLite allows competing processes to commit without exclusive ownership", async (context) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-native-writer-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "writer.sqlite");
  const log = join(dir, "effects.log");
  const holder = spawn(process.execPath, [probe, db, "hold", log], {
    timeout: timeoutMs,
    windowsHide: true,
  });
  const opened = new Promise<void>((resolve, reject) => {
    holder.stdout.on("data", (data) => {
      if (String(data).includes("opened")) {
        resolve();
      }
    });
    holder.once("error", reject);
    holder.once("exit", (code) => reject(new Error(`Writer exited before opening: ${code}`)));
  });
  const exited = new Promise<void>((resolve) => holder.once("close", () => resolve()));
  try {
    await opened;
    const competing = await run(db, "write", log);
    assert.match(competing.stdout, /second writer committed/u);
    assert.equal(holder.exitCode, null);
  } finally {
    holder.stdin.end("release\n");
    await exited;
  }
});
