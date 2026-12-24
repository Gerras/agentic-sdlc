import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createReadTool } from "@earendil-works/pi-coding-agent";
import { createProject } from "./fixtures/intake-cli.js";
import { launch } from "./fixtures/pi-start.js";

for (const disablePrototype of [false, true]) {
  test(`production Pi start accepts a checked candidate (prototype disabled: ${disablePrototype})`, async (context) => {
    const { target, provider, result } = await launch(context, "approve", disablePrototype);
    assert.ok(!("code" in result), result.stderr || result.stdout);
    assert.ok(result.stdout.trim(), result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "accepted");
    assert.equal(report.repairs, 0);
    assert.equal(report.attempts[0].implementation.sdk, "1.7.0");
    assert.equal(report.attempts[0].implementation.initialMessages, 0);
    assert.ok(
      report.attempts[0].implementation.toolEvents.some(
        (event: { name: string; error: boolean }) => event.name === "edit" && !event.error,
      ),
    );
    assert.ok(
      report.attempts[0].implementation.toolEvents.some(
        (event: { callId: string; error: boolean }) =>
          event.callId === "denied_write" && event.error,
      ),
    );
    assert.deepEqual(report.attempts[0].review.receipt.tools, ["read"]);
    assert.equal(report.attempts[0].review.receipt.initialMessages, 0);
    assert.ok(
      report.attempts[0].review.receipt.toolEvents.some(
        (event: { name: string; error: boolean }) => event.name === "read" && !event.error,
      ),
    );
    assert.ok(
      report.attempts[0].review.receipt.toolEvents.some(
        (event: { callId: string; error: boolean }) =>
          event.callId === "denied_read" && event.error,
      ),
    );
    assert.equal(report.attempts[0].checks[0].name, "quantity");
    assert.equal(report.attempts[0].checks[0].passed, true);
    assert.equal(report.attempts[0].checks[0].exitCode, 0);
    assert.match(report.attempts[0].checks[0].stdout, /# tests 1\r?\n# suites 0\r?\n# pass 1/u);
    assert.equal(report.attempts[0].checks[0].digest, report.attempts[0].candidate.digest);
    assert.equal(
      JSON.parse(report.attempts[0].review.receipt.response).binding.candidateDigest,
      report.attempts[0].candidate.digest,
    );
    assert.match(report.attempts[0].candidate.diff, /return String\(quantity\)/u);
    assert.equal(readFileSync(report.patchPath, "utf8"), report.attempts[0].candidate.diff);
    assert.equal(
      createHash("sha256").update(readFileSync(report.patchPath)).digest("hex"),
      report.attempts[0].candidate.patchDigest,
    );
    assert.equal(provider.requests.length, 6);
    execFileSync("git", ["apply", "--check", report.patchPath], {
      cwd: target.project,
      stdio: "pipe",
    });
  });
}

test("Pi initialization failure prevents all provider dispatch", async (context) => {
  const { provider, result } = await launch(context, "approve", true, "sdk");
  assert.equal("code" in result && result.code, 1);
  assert.match(result.stderr, /Pi initialization failed/u);
  assert.equal(provider.requests.length, 0);
});

for (const mode of ["wrong-digest", "reject", "bad-edit"] as const) {
  test(`production Pi start refuses acceptance: ${mode}`, async (context) => {
    const { result } = await launch(context, mode, true);
    assert.equal("code" in result && result.code, 1, result.stderr);
    assert.ok(result.stdout.trim(), result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "unverified");
    assert.equal(report.repairs, mode === "bad-edit" ? 1 : 0);
    assert.equal(report.attempts[0].checks[0].passed, mode !== "bad-edit");
    if (mode === "bad-edit") {
      assert.equal(report.repairCause.kind, "check_failure");
      assert.equal(report.attempts[1].checks[0].passed, false);
      assert.equal(report.attempts[1].review, undefined);
    }
  });
}

test("pinned Pi native read cwd alone does not confine a tool", async (context) => {
  const project = createProject(context);
  const outside = join(dirname(project), "outside.txt");
  writeFileSync(outside, "synthetic-outside-sentinel");
  const native = createReadTool(project);
  const result = await native.execute("outside-probe", { path: outside });
  assert.deepEqual(result.content, [{ type: "text", text: "synthetic-outside-sentinel" }]);
});

test("unavailable configured model prevents Pi role dispatch", async (context) => {
  const { provider, result } = await launch(context, "approve", true, "model");
  assert.equal("code" in result && result.code, 1);
  assert.match(result.stderr, /Pi initialization failed/u);
  assert.equal(provider.requests.length, 0);
});

test("production Pi start preserves the operator alternate index at an earlier revision", async (context) => {
  const { target, result, index } = await launch(
    context,
    "approve",
    true,
    false,
    "alternate-index",
  );
  assert.ok(index);
  assert.ok(!("code" in result), result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "accepted");
  assert.equal(report.base, target.base);
  assert.deepEqual(readFileSync(index.indexPath), index.bytes);
  const candidate = join(dirname(report.reportPath), "candidate");
  assert.ok(readFileSync(join(candidate, ".git", "index")).length > 0);
  const entries = execFileSync("git", ["-c", "core.fsmonitor=false", "ls-files", "--stage"], {
    cwd: candidate,
    encoding: "utf8",
  });
  assert.match(entries, /src\/quantity\.mjs/u);
  assert.doesNotMatch(entries, /newer\.txt|staged-marker\.txt/u);
});

test("production Pi start rejects a non-UTF-8 patch before review or acceptance", async (context) => {
  const { result, provider } = await launch(context, "approve", true, false, "latin1");
  assert.equal("code" in result && result.code, 1, result.stdout || result.stderr);
  assert.match(result.stderr, /Git output contains unsupported non-UTF-8 bytes/u);
  assert.equal(provider.requests.length, 4);
  assert.equal(result.stdout.trim(), "");
});

test("native Pi tool_call blocks denied metadata probes while quoted and accented roots remain usable", async (context) => {
  const { result, probe } = await launch(context, "approve", true, false, "metadata");
  assert.ok(probe);
  assert.ok(!("code" in result), result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "accepted");
  assert.ok(report.reportPath.includes("O'Brien José run-state"));
  const events = report.attempts[0].implementation.toolEvents;
  for (const id of [
    "outside_read",
    "outside_edit",
    "outside_write",
    "alias_read",
    "alias_edit",
    "alias_write",
  ]) {
    assert.ok(
      events.some(
        (event: { callId: string; error: boolean }) => event.callId === id && event.error,
      ),
      id,
    );
  }
  for (const id of ["edit_1", "allowed_write"]) {
    assert.ok(
      events.some(
        (event: { callId: string; error: boolean }) => event.callId === id && !event.error,
      ),
      id,
    );
  }
  assert.ok(
    report.attempts[0].review.receipt.toolEvents.some(
      (event: { callId: string; error: boolean }) => event.callId === "read_1" && !event.error,
    ),
  );
  assert.match(report.attempts[0].candidate.diff, /src\/allowed-note\.txt/u);
  const observed = readFileSync(probe.log, "utf8").trim().split(/\r?\n/u);
  assert.ok(observed.includes("installed"));
  assert.deepEqual(
    observed.filter((line) => line !== "installed"),
    [],
  );
  for (const name of ["read", "edit", "write"]) {
    assert.equal(readFileSync(join(probe.root, `${name}.txt`), "utf8"), "outside sentinel\n");
  }
});
