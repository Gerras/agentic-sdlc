import assert from "node:assert/strict";
import { mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startIntake } from "../src/controller/intake/start.js";
import { draftArtifacts } from "../v2/request-artifacts.js";
import { parseDiscovery } from "../v2/request-draft.js";

test("a proposed regression needs a verified source read and never authorizes delivery", async () => {
  using temp = mkdtempDisposableSync(join(realpathSync(tmpdir()), "proposal-"));
  const path = "src/amount.ts";
  const answer = {
    kind: "draft",
    change: "fix-amount-display",
    summary: "Avoid a negative sign on displayed zero.",
    files: [path],
    evidence: [path],
    assumptions: "The display rounds to two places.",
    risk: "Preserve real negatives.",
    steps: ["Normalize only the rounded display value."],
    when: "An amount rounds to signed zero",
    expected: "Show $0.00.",
    regression: "Compare -0 with a genuine negative amount.",
  };
  const parse = (value: unknown, error = false) =>
    parseDiscovery(
      {
        response: JSON.stringify(value),
        toolEvents: [{ name: "read", path, callId: "a", error }],
      },
      [path, "other.ts"],
      "openspec",
    );
  assert.throws(() => parse(answer, true), /verified reads/u);
  assert.throws(() => parse({ ...answer, evidence: ["other.ts"] }), /verified reads/u);
  assert.throws(() => parse({ ...answer, checks: ["trust-me"] }), /Invalid planning response/u);
  assert.throws(() => parse({ ...answer, change: "../overwrite" }), /Invalid planning response/u);
  const probe = {
    file: path,
    exportName: "amount",
    cases: [{ args: [{ negativeZero: true }], expected: "$0.00" }],
  };
  assert.throws(() => parse({ ...answer, probe: { ...probe, file: "other.ts" } }));
  assert.throws(() => parse({ ...answer, probe: { ...probe, command: "anything" } }));
  assert.throws(() =>
    parse({ ...answer, probe: { ...probe, cases: [...probe.cases, ...probe.cases] } }),
  );
  const draft = parse({ ...answer, probe });
  assert.equal(draft.kind, "draft");
  const digest = await draftArtifacts(temp.path, draft);
  assert.match(digest, /^[0-9a-f]{64}$/u);
  const intake = await startIntake({
    project: temp.path,
    specRoot: "openspec",
    change: answer.change,
  });
  assert.equal(intake.status, "planning_required");
  assert.deepEqual(intake.tasks[0]?.writeScope, [path]);
  assert.deepEqual(intake.initialTaskIds, []);
  assert.equal(intake.planning.length, 1);
  assert.match(intake.planning[0] ?? "", /named check/u);
});
