import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
    assert.equal(report.implementation.sdk, "1.7.0");
    assert.equal(report.implementation.initialMessages, 0);
    assert.ok(
      report.implementation.toolEvents.some(
        (event: { name: string; error: boolean }) => event.name === "edit" && !event.error,
      ),
    );
    assert.ok(
      report.implementation.toolEvents.some(
        (event: { callId: string; error: boolean }) =>
          event.callId === "denied_write" && event.error,
      ),
    );
    assert.deepEqual(report.review.tools, ["read"]);
    assert.equal(report.review.initialMessages, 0);
    assert.ok(
      report.review.toolEvents.some(
        (event: { name: string; error: boolean }) => event.name === "read" && !event.error,
      ),
    );
    assert.ok(
      report.review.toolEvents.some(
        (event: { callId: string; error: boolean }) =>
          event.callId === "denied_read" && event.error,
      ),
    );
    assert.equal(report.check.name, "quantity");
    assert.equal(report.check.passed, true);
    assert.equal(report.check.exitCode, 0);
    assert.match(report.check.stdout, /# tests 1\r?\n# suites 0\r?\n# pass 1/u);
    assert.equal(report.check.digest, report.candidate.digest);
    assert.equal(JSON.parse(report.review.response).digest, report.candidate.digest);
    assert.match(report.candidate.diff, /return String\(quantity\)/u);
    assert.equal(readFileSync(report.patchPath, "utf8"), report.candidate.diff);
    assert.equal(provider.requests.length, 4);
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
    assert.equal(report.repairs, 0);
    assert.equal(report.check.passed, mode !== "bad-edit");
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
