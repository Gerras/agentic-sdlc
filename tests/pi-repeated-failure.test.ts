import assert from "node:assert/strict";
import { test } from "node:test";
import { repeatedAssertion, repeatReason } from "../v2/repeated-failure.js";
import { assertCounted } from "./fixtures/pi-budget.js";
import { replaceCheckSource } from "./fixtures/pi-check-process.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

const checks = {
  repeat: 'test("private test", () => assert.equal(formatQuantity(0), "wrong"));',
  different:
    'test("private test", () => { if (formatQuantity(undefined) === "0") assert.equal(0, 1); else assert.equal(1, 2); });',
};

for (const variant of ["repeat", "different"] as const) {
  test(`9.1 assertion sites across one real repair: ${variant}`, async (context) => {
    const run = await recoveryProject(context, "durable-repair", undefined, {
      preload: new URL("./fixtures/pi-progress-tty.js", import.meta.url),
    });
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
    if (variant === "different") {
      assert.equal(report.repeatedFailure, undefined);
      assert.equal(report.reason, "Repair checks failed");
      assert.doesNotMatch(result.stderr, /same assertion/u);
    } else {
      assert.deepEqual(report.repeatedFailure, {
        kind: "check_failure",
        check: "quantity",
        testOrdinal: 1,
        line: site.assertion.line,
        column: site.assertion.column,
        partial: false,
      });
      assert.match(result.stderr, /same assertion/u);
      assert.match(result.stderr, /One repair spent.*Developer/u);
      assert.doesNotMatch(result.stderr, /private test|TAP version|synthetic-key/u);
    }
    assertCounted(report, run.provider.sendIds);
    assert.equal((await run.resume(report.runId).done).stdout, result.stdout);
    assert.equal(run.provider.arrivals.length, 6);
  });
}

const failed = {
  kind: "test",
  name: "same label",
  passed: false,
  skipped: false,
  todo: false,
  assertion: { line: 4, column: 27, operator: "strictEqual" },
} as const;
const passed = {
  kind: "test",
  name: failed.name,
  passed: true,
  skipped: false,
  todo: false,
} as const;
const repaired = [{ name: "quantity", observations: [passed, failed] }];

test("a repaired first test leaves a repeat at the second assertion", () => {
  const before = [{ name: "quantity", observations: [failed, failed] }];
  const remaining = repeatedAssertion(before, repaired);
  assert.ok(remaining);
  assert.deepEqual(remaining, {
    kind: "check_failure",
    check: "quantity",
    testOrdinal: 2,
    line: 4,
    column: 27,
    partial: true,
  });
  assert.match(repeatReason(remaining), /Some original assertions/u);
});

test("a duplicate name at the same site cannot hide a changed test ordinal", () => {
  const before = [{ name: "quantity", observations: [failed, passed] }];
  assert.equal(repeatedAssertion(before, repaired), undefined);
});
