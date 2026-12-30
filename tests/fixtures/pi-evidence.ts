import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { acceptanceBinding } from "../../v2/acceptance.js";
import { requireIndependentEvidence } from "../../v2/acceptance-review.js";
import type { Attempt } from "../../v2/attempt.js";
import { acceptPlan } from "../../v2/bindings.js";
import { digest } from "../../v2/candidate.js";
import { openRunStorage } from "../../v2/durable-storage.js";
import { parseReview } from "../../v2/review.js";
import { type RunState, readTransactionalRun, writeRun } from "../../v2/workflow-state.js";

/** Delivers intentionally incompatible evidence in the actual native document after the CLI owner stops. */
export async function alterEvidence(
  directory: string,
  alter: (state: RunState) => void,
  expectedStatus: RunState["status"] = "running",
) {
  const storage = await openRunStorage(join(directory, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const root = await harness.root(ctx);
    await root.commit(async (tx) => {
      const state = await readTransactionalRun(tx, root.id);
      assert.equal(state.status, expectedStatus);
      alter(state);
      await writeRun(tx, root.id, state);
    }, ctx);
  } finally {
    await harness.close(ctx);
  }
}

const gitTimeoutMs = 30_000;

/** Reproduces the sealed tree and exact file digest from the exported patch on a separate clean base. */
export function reproducePatch(
  project: string,
  base: string,
  attempt: Attempt,
  destination: string,
) {
  /** Executes actual fixture Git with stable checkout settings and no filesystem-monitor daemon. */
  function git(cwd: string, ...args: string[]) {
    return execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", ...args],
      { cwd, encoding: "utf8", timeout: gitTimeoutMs, stdio: ["ignore", "pipe", "pipe"] },
    );
  }
  assert.equal(
    createHash("sha256").update(readFileSync(attempt.patchPath)).digest("hex"),
    attempt.candidate.patchDigest,
  );
  git(project, "clone", "--no-local", "--no-checkout", "--", project, destination);
  git(destination, "checkout", "--detach", base);
  git(destination, "apply", "--index", attempt.patchPath);
  assert.equal(git(destination, "write-tree").trim(), attempt.candidate.tree);
  assert.equal(digest(destination), attempt.candidate.digest);
}

/** Challenges the real accepted receipts in memory without repeating role or check effects. */
export function challengeReceipts(original: RunState) {
  const state = structuredClone(original);
  const plan = state.plan?.accepted;
  const attempt = state.attempts[0];
  assert.ok(plan && attempt?.review);
  const { binding } = attempt.review;
  const { task } = state.admission;
  const accepted = acceptanceBinding(state);
  assert.equal(accepted.candidateDigest, attempt.candidate.digest);

  const reused = structuredClone(state);
  const reviewer = reused.attempts[0]?.review?.receipt;
  assert.ok(reviewer);
  reviewer.invocationId = plan.binding.invocationId;
  assert.throws(() => requireIndependentEvidence(reused), /reused a role session or invocation/u);

  const originalPaths = attempt.candidate.paths;
  attempt.candidate.paths = [];
  assert.throws(() => acceptanceBinding(state), /Acceptance candidate scope or risk changed/u);
  attempt.candidate.paths = originalPaths;

  for (const badBinding of [undefined, { ...plan.binding, requirementsDigest: "different" }]) {
    const response = JSON.stringify({ ...plan, binding: badBinding });
    assert.throws(
      () => acceptPlan(response, plan.binding, task),
      /Missing Plan binding|Incompatible Plan binding: requirementsDigest/u,
    );
  }
  const wrong = {
    binding,
    decision: "changes_requested",
    finding: {
      scenarioId: plan.scenarios[0],
      candidateDigest: "different",
      observation: "Wrong candidate",
    },
  };
  assert.throws(
    () => parseReview(JSON.stringify(wrong), binding, plan.scenarios),
    /incompatible Review finding/u,
  );
  const missing = { decision: "approved", binding: { ...binding, checkDigest: undefined } };
  assert.throws(
    () => parseReview(JSON.stringify(missing), binding, plan.scenarios),
    /Incompatible Review binding: checkDigest/u,
  );

  attempt.review.binding = { ...binding, candidateDigest: "different" };
  assert.throws(() => acceptanceBinding(state), /Acceptance Review binding/u);
  attempt.review.binding = binding;

  const check = attempt.checks[0];
  assert.ok(check?.passed);
  // A step identity cannot be grafted onto an ordinary candidate or its receipts.
  attempt.candidate.binding.taskId = "other";
  assert.throws(() => acceptanceBinding(state), /Acceptance candidate binding/u);
  delete attempt.candidate.binding.taskId;
  attempt.review.binding = { ...binding, taskId: "other" };
  assert.throws(() => acceptanceBinding(state), /Acceptance Review binding/u);
  attempt.review.binding = binding;
  check.binding.taskId = "other";
  assert.throws(() => acceptanceBinding(state), /lacks current passing check evidence/u);
  delete check.binding.taskId;
  const global = check.observations?.find((item) => item.kind === "summary" && item.file === null);
  assert.ok(global);
  // Leave the earlier passing flag and TAP intact while removing registered observations.
  check.stderr = `${JSON.stringify(global)}\n`;
  assert.throws(() => acceptanceBinding(state), /lacks current passing check evidence/u);
  attempt.checks = [];
  assert.throws(() => acceptanceBinding(state), /lacks current passing check evidence/u);
}
