import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { CheckPhase, checkResult } from "../v2/check.js";
import { checkArguments, ObservationKind } from "../v2/check-observations.js";
import { replaceCheckSource } from "./fixtures/pi-check-process.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { createProject, writeFixture } from "./fixtures/project.js";

const reporterTimeoutMs = 15_000;

/** Runs only the fixed examples in this file and feeds the actual reporter output to our check policy. */
function classify(context: TestContext, source: string) {
  const cwd = createProject(context);
  const file = "quantity.test.mjs";
  const path = join(cwd, file);
  writeFixture(cwd, { [file]: source });
  const args = checkArguments(file);
  const mounted = `/candidate/${file}`;
  assert.equal(args.pop(), mounted);
  const result = spawnSync(process.execPath, [...args, path], {
    cwd,
    env: { SystemRoot: process.env.SystemRoot },
    encoding: "utf8",
    timeout: reporterTimeoutMs,
    windowsHide: true,
  });
  assert.ifError(result.error);
  assert.ok(result.status !== null, result.stderr);
  // Only the file identifier differs from the one in the isolated Docker mount.
  const stderr = result.stderr.replaceAll(JSON.stringify(path), JSON.stringify(mounted));
  return checkResult(
    "fixture",
    { name: "quantity", file, tests: 1, phase: CheckPhase.PreReview },
    { stdout: result.stdout, stderr, status: result.status },
  );
}

const bogusTap = [
  "TAP version 13",
  "ok 1 - invented",
  "1..1",
  "# tests 1",
  "# suites 0",
  "# pass 1",
  "# fail 0",
  "# cancelled 0",
  "# skipped 0",
  "# todo 0",
  "# duration_ms 1",
].join("\n");
const bogusCounts = {
  tests: 1,
  passed: 1,
  failed: 0,
  cancelled: 0,
  skipped: 0,
  todo: 0,
  topLevel: 1,
  suites: 0,
};
const bogusLogs = [
  `console.log(${JSON.stringify(bogusTap)})`,
  `console.error(${JSON.stringify(JSON.stringify({ kind: "test", name: "invented", passed: true, skipped: false, todo: false }))})`,
  `console.error(${JSON.stringify(JSON.stringify({ kind: "summary", file: "/candidate/checks/quantity.test.mjs", success: true, counts: bogusCounts }))})`,
  `console.error(${JSON.stringify(JSON.stringify({ kind: "summary", file: null, success: true, counts: bogusCounts }))})`,
].join(";\n");

const cases = [
  {
    name: "comment-only",
    source: "// No registered acceptance test.\n",
    exit: 0,
    counts: undefined,
  },
  { name: "exit-zero", source: "process.exit(0);", exit: 0, counts: undefined },
  { name: "printed-pass", source: bogusLogs, exit: 0, counts: undefined },
  {
    name: "skipped",
    source: 'import {test} from "node:test"; test("skipped", {skip: true}, () => {});',
    exit: 0,
    counts: { skipped: 1, passed: 0 },
  },
  {
    name: "todo",
    source: 'import {test} from "node:test"; test("todo", {todo: true}, () => {});',
    exit: 0,
    counts: { todo: 1, passed: 0 },
  },
  {
    name: "mismatched",
    source: 'import {test} from "node:test"; test("one", () => {}); test("two", () => {});',
    exit: 0,
    counts: { tests: 2, passed: 2 },
  },
  {
    name: "failed with fake pass",
    source: `import {test} from "node:test"; test("real failure", () => { ${bogusLogs}; throw new Error("actual failure"); });`,
    exit: 1,
    counts: { failed: 1, passed: 0 },
  },
];

for (const fixture of cases) {
  test(`check evidence refuses ${fixture.name}`, (context) => {
    const receipt = classify(context, fixture.source);
    assert.equal(receipt.passed, false);
    assert.equal(receipt.outcome, "inconclusive");
    assert.equal(receipt.exitCode, fixture.exit);
    const file = receipt.observations?.find(
      (event) => event.kind === ObservationKind.Summary && event.file !== null,
    );
    if (fixture.counts) {
      assert.ok(file?.kind === ObservationKind.Summary);
      assert.partialDeepStrictEqual(file.counts, fixture.counts);
    } else {
      // Node's synthetic file wrapper still reports one pass, but provided no registered-test summary.
      assert.equal(file, undefined);
      assert.match(receipt.stdout, /# tests 1\r?\n# suites 0\r?\n# pass 1/u);
      assert.ok(
        receipt.observations?.some(
          (event) => event.kind === ObservationKind.Summary && event.file === null,
        ),
      );
    }
  });
}

for (const fixture of cases.filter(({ name }) =>
  ["comment-only", "printed-pass", "failed with fake pass"].includes(name),
)) {
  test(`isolated ${fixture.name} stops before Review and Repair on restart`, async (context) => {
    const run = await recoveryProject(context, "approve");
    replaceCheckSource(run.target, fixture.source);
    const stopped = await run.startRun().done;
    assert.equal(stopped.code, 1, stopped.stderr);
    const report = reportOf(stopped.stdout);
    assert.equal(report.status, "unverified");
    assert.equal(report.acceptance, undefined);
    assert.equal(report.attempts.length, 1);
    assert.equal(report.repairs, 0);
    assert.equal(report.repairCause, undefined);
    assert.equal(report.attempts[0]?.review, undefined);
    assert.equal(run.provider.requests.length, 4);
    const receipt = report.attempts[0]?.checks[0];
    assert.ok(receipt);
    assert.equal(receipt.outcome, "inconclusive");
    assert.deepEqual(reportOf((await run.resume(report.runId).done).stdout), report);
    assert.equal(run.provider.requests.length, 4);
  });
}

test("native registered suite tests with incidental stdout and stderr remain verifiable", (context) => {
  const receipt = classify(
    context,
    `import {describe,it} from "node:test";
import assert from "node:assert/strict";
describe("quantity", () => it("zero", () => {
  ${bogusLogs};
  assert.equal(1, 1);
}));`,
  );
  assert.ok(receipt.passed, receipt.stderr);
  const observed = receipt.observations;
  assert.deepEqual(
    observed?.filter((event) => event.kind === ObservationKind.Test),
    [{ kind: ObservationKind.Test, name: "zero", passed: true, skipped: false, todo: false }],
  );
  assert.match(receipt.stdout, /# ok 1 - invented/u);
  assert.ok(
    observed?.some(
      (event) =>
        event.kind === ObservationKind.Summary && event.file !== null && event.counts.suites === 1,
    ),
  );
});
