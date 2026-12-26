import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../v2/candidate.js";
import { assertCounted } from "./fixtures/pi-budget.js";
import { replaceCheckSource } from "./fixtures/pi-check-process.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

const checks = {
  repeat: 'test("private test", () => assert.equal(formatQuantity(0), "wrong"));',
  swapped:
    'for (const expected of ["", "0"]) test("same label", () => assert.equal(formatQuantity(undefined), expected));',
  different:
    'test("private test", () => { if (formatQuantity(undefined) === "0") assert.equal(0, 1); else assert.equal(1, 2); });',
  partial:
    'test("blank", () => assert.equal(formatQuantity(undefined), ""));\ntest("private test", () => assert.equal(formatQuantity(0), "wrong"));',
};

for (const variant of ["repeat", "different", "partial", "swapped"] as const) {
  test(`9.1 assertion sites across one real repair: ${variant}`, async (context) => {
    const run = await recoveryProject(context, "durable-repair", undefined, {
      preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
    });
    const { project } = run.target;
    if (variant === "partial" || variant === "swapped") {
      const profile = join(project, "openspec/harness.json");
      writeFileSync(profile, readFileSync(profile, "utf8").replace('"tests":1', '"tests":2'));
      git(project, "add", "openspec/harness.json");
    }
    replaceCheckSource(
      run.target,
      [
        'import {test} from "node:test";',
        'import assert from "node:assert/strict";',
        'import {formatQuantity} from "../src/quantity.mjs";',
        checks[variant],
      ].join("\n"),
    );

    const result = await run.startRun().done;
    assert.equal(result.code, 1, result.stderr);
    const report = reportOf(result.stdout);
    const [a, b] = report.attempts;
    assert.ok(a && b);
    assert.equal(report.status, "unverified");
    assert.equal(report.repairs, 1);
    assert.equal(report.executions.length, 1);
    assert.equal(report.pending, undefined);
    assert.equal(b.review, undefined);
    assert.notEqual(a.candidate.digest, b.candidate.digest);
    assert.equal(a.checks[0]?.outcome, "assertion_failed");
    assert.equal(b.checks[0]?.outcome, "assertion_failed");
    const site = b.checks[0].observations?.find(
      (event) => event.kind === "test" && event.assertion,
    );
    assert.ok(site?.kind === "test" && site.assertion?.column);
    if (variant === "different" || variant === "swapped") {
      assert.equal(report.repeatedFailure, undefined);
      assert.equal(report.reason, "Repair checks failed");
      assert.doesNotMatch(result.stderr, /same assertion/u);
    } else {
      assert.deepEqual(report.repeatedFailure, {
        kind: "check_failure",
        check: "quantity",
        testOrdinal: variant === "partial" ? 2 : 1,
        line: site.assertion.line,
        column: site.assertion.column,
        partial: variant === "partial",
      });
      assert.match(
        result.stderr,
        variant === "partial" ? /Some original assertions/u : /same assertion/u,
      );
      assert.match(result.stderr, /One repair spent.*Developer/u);
      assert.doesNotMatch(result.stderr, /private test|TAP version|synthetic-key/u);
    }
    assertCounted(report, run.provider.sendIds);
    assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
    assert.equal(run.provider.arrivals.length, 6);
  });
}
