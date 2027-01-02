import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { digest } from "../v2/candidate.js";
import { checkResult } from "../v2/check.js";
import { createCheck, executeCheck, inspectCheck } from "../v2/check-container.js";
import { checkDocker, dockerIdentity, reconcileCheck } from "../v2/check-docker.js";
import { stageCheck } from "../v2/check-input.js";
import { draftCheck, stageProbe } from "../v2/draft-probe.js";
import type { RequestDraft } from "../v2/request-draft.js";
import { createProject, writeFixture } from "./fixtures/project.js";

const file = "src/example.mjs";
const draft: RequestDraft = {
  kind: "draft",
  change: "keep-sign",
  summary: "Check the sign of a value.",
  files: [file],
  evidence: [file],
  assumptions: "One primitive argument.",
  risk: "Local function only.",
  steps: ["Preserve the sign."],
  when: "The argument is negative zero",
  expected: "Return true.",
  regression: "Compare both signs.",
  probe: {
    file,
    exportName: "negative",
    cases: [
      { args: [{ negativeZero: true }], expected: true },
      { args: [0], expected: false },
    ],
  },
};

test("a protected regression never overwrites source and its staged bytes must stay intact", (t) => {
  const root = createProject(t);
  const directory = createProject(t);
  writeFixture(root, { [file]: "export const negative = n => Object.is(n, -0);" });
  const original = digest(root);
  const check = draftCheck(draft);
  assert.ok(check);
  const staged = stageCheck({ root, candidate: { digest: original } }, directory, randomUUID());
  assert.throws(() => stageProbe(staged, { ...check, file }), /Invalid sealed/u);
  assert.throws(() => stageProbe(staged, { ...check, probeDigest: "changed" }), /Invalid sealed/u);
  const remove = stageProbe(staged, check);
  assert.throws(() => stageProbe(staged, check), /EEXIST/u);
  remove();
  assert.equal(digest(staged), original);
  const altered = stageProbe(staged, check);
  appendFileSync(join(staged, check.file), "// changed");
  assert.throws(altered, /changed during execution/u);
  assert.equal(digest(root), original);
});

test("a module assertion is inconclusive even alongside an actual probe mismatch", async (t) => {
  const root = createProject(t);
  const directory = createProject(t);
  writeFixture(root, {
    [file]: [
      'import assert from "node:assert/strict";',
      "export function negative(n) {",
      "  if (Object.is(n, 0)) assert.equal(1, 2);",
      "  return false;",
      "}",
    ].join("\n"),
  });
  const check = draftCheck(draft);
  assert.ok(check);
  const original = digest(root);
  const id = randomUUID();
  const owner = randomUUID();
  const staged = stageCheck({ root, candidate: { digest: original } }, directory, id);
  const remove = stageProbe(staged, check);
  const docker = checkDocker(directory, dockerIdentity(directory));
  try {
    const container = createCheck(docker, id, owner, staged, check.file);
    inspectCheck(docker, container, staged, check.file);
    const result = await executeCheck(docker, container, t.signal);
    const evidence = checkResult(original, check, result);
    assert.equal(evidence.exitCode, 1);
    const tests = evidence.observations?.filter((item) => item.kind === "test");
    assert.ok(tests);
    assert.equal(tests.length, 2);
    assert.equal(tests[0]?.assertion?.operator, "strictEqual");
    assert.equal(tests[1]?.assertion, undefined);
    assert.equal(evidence.outcome, "inconclusive");
  } finally {
    reconcileCheck(docker, id, owner);
    remove();
  }
  assert.equal(digest(staged), original);
});
