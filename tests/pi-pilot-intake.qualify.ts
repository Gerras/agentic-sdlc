import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { startIntake } from "../src/controller/intake/start.js";
import { artifactDigest, requirementsIdentity, requirePlan } from "../v2/bindings.js";
import { checkout, digest, git } from "../v2/candidate.js";
import { checkResult, namedCheck } from "../v2/check.js";
import { createCheck, executeCheck, inspectCheck } from "../v2/check-container.js";
import { checkDocker, dockerIdentity, reconcileCheck } from "../v2/check-docker.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { readBudget } from "../v2/inference-budget.js";
import { readRun } from "../v2/workflow-state.js";
import { createProject } from "./fixtures/intake-cli.js";
import { assertCounted } from "./fixtures/pi-budget.js";
import { cliLauncher } from "./fixtures/pi-cli-launch.js";
import { controlledProvider } from "./fixtures/pi-provider.js";
import { reportOf } from "./fixtures/pi-recovery.js";

const nextPilot = process.env.PI_PILOT_CHANGE === "add-repair-approval-help";
const change = nextPilot ? "add-repair-approval-help" : "add-resume-help-example";
const taskId = "1.1";
const scenario = nextPilot
  ? "cli-help#Repair%20approval%20guidance/Approve%20one%20pending%20repair"
  : "cli-help#Worked%20resume%20command/Worked%20resume%20example";
const checkName = nextPilot ? "repair-approval-help" : "resume-help";
const checkFile = `openspec/changes/${change}/${checkName}.test.mjs`;
const writeScope = ["v2/cli.ts"];

// Explicit qualification of the prepared, still-red Git base. The regular suite must
// remain green both before and after the pilot implementation.
test("qualifies the selected committed pilot intake and protected red scenario", async (t) => {
  const revision = process.env.PI_PILOT_BASE;
  assert.ok(revision && /^[a-f0-9]{40}$/u.test(revision), "Select a pinned PI_PILOT_BASE");
  const project = createProject(t);
  const base = checkout(process.cwd(), project, revision);
  const root = realpathSync(project);
  const original = digest(root);
  const intake = await startIntake({ project: root, specRoot: "openspec", change });
  assert.equal(intake.status, "ready");
  assert.deepEqual(intake.initialTaskIds, [taskId]);
  assert.equal(intake.tasks.length, 1);
  const task = intake.tasks[0];
  assert.ok(task);
  assert.equal(task.id, taskId);
  assert.equal(task.checked, false);
  assert.deepEqual(task.dependsOn, []);
  assert.deepEqual(task.scenarios, [scenario]);
  assert.deepEqual(task.writeScope, writeScope);
  assert.deepEqual(task.checks, [checkName]);
  assert.deepEqual(
    intake.scenarios.map((entry) => entry.id),
    [scenario],
  );

  const check = namedCheck(intake.specRoot, checkName);
  assert.deepEqual(check, { name: checkName, file: checkFile, tests: 1, phase: "pre-review" });
  const artifacts = ["proposal.md", "design.md"].map((file) =>
    readFileSync(join(intake.specRoot, "changes", change, file), "utf8"),
  );
  const requirementsDigest = requirementsIdentity({
    change,
    base,
    task,
    requirements: intake.scenarios,
    artifacts,
    checks: [check],
  });

  const outside = dirname(root);
  const profile = join(outside, "profile");
  mkdirSync(profile);
  const provider = await controlledProvider("pilot-plan");
  t.after(provider.close);
  /** Sets a synthetic test model. Only the qualified loopback route may be dispatched. */
  function modelProfile(baseUrl: string) {
    writeFileSync(
      join(profile, "models.json"),
      JSON.stringify({
        providers: {
          qualification: {
            baseUrl,
            api: "openai-completions",
            apiKey: "synthetic-key",
            models: [
              { id: "controlled", name: "Controlled", contextWindow: 8192, maxTokens: 1024 },
            ],
          },
        },
      }),
    );
  }
  const stateDir = join(outside, "state");
  const launch = cliLauncher(
    t,
    {
      ...process.env,
      AGENTIC_SDLC_PI_PROFILE: profile,
      AGENTIC_SDLC_PI_MODEL: "qualification/controlled",
      NODE_OPTIONS: `--import=${new URL("./fixtures/pi-disable.js", import.meta.url).href}`,
    },
    stateDir,
  );
  const args = [
    "--project",
    root,
    "--change",
    change,
    "--revision",
    base,
    "--max-submissions",
    "2",
  ];

  // localhost is deliberately outside the current literal 127.0.0.1 route contract.
  // If dispatch were to bypass initialization it would target only the local fixture.
  modelProfile(provider.url.replace("127.0.0.1", "localhost"));
  const refused = await launch(args, false, join(outside, "refused")).done;
  assert.equal(refused.code, 1, refused.stderr);
  assert.match(
    refused.stderr,
    /Pi initialization requires an available loopback qualification model/u,
  );
  assert.doesNotMatch(refused.stderr, /Run admitted/u);
  assert.equal(provider.arrivals.length, 0);
  modelProfile(provider.url);

  const stopped = await launch(args).done;
  assert.equal(stopped.code, 1, stopped.stderr);
  const report = reportOf(stopped.stdout);
  assert.equal(report.task, taskId);
  assert.equal(report.requirementsDigest, requirementsDigest);
  assert.equal(report.status, "budget_blocked");
  assert.match(report.budgetBlocker ?? "", /budget exhausted/u);
  assert.deepEqual(report.attempts, []);
  assert.equal(report.activeCheck, undefined);
  assert.equal(report.budget.settled, 2);
  assert.equal(report.budget.remaining, 0);
  assert.equal(provider.arrivals.length, 2);
  assertCounted(report, provider.sendIds);
  assert.ok(report.plan);
  const { accepted, receipt } = report.plan;
  requirePlan(accepted, { runId: report.runId, taskId, requirementsDigest });
  assert.deepEqual(accepted.scenarios, [scenario]);
  assert.deepEqual(accepted.writeScope, writeScope);
  assert.deepEqual(accepted.checks, [checkName]);
  assert.equal(receipt.role, "planner");
  assert.equal(receipt.sdk, "1.7.0");
  assert.equal(receipt.invocationId, accepted.binding.invocationId);
  assert.deepEqual(receipt.tools, ["read"]);
  assert.deepEqual(
    receipt.toolEvents.map(({ name, path, error }) => ({ name, path, error })),
    [{ name: "read", path: "v2/cli.ts", error: false }],
  );
  for (const reservation of report.budget.reservations) {
    assert.equal(reservation.role, "planner");
    assert.equal(reservation.invocationId, accepted.binding.invocationId);
    assert.equal(reservation.sessionId, receipt.sessionId);
  }

  // Reopen the authoritative native document without scheduling tasks.
  const storage = await openRunStorage(join(stateDir, report.runId, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    context,
  );
  try {
    const conversation = await harness.root(context);
    const stored = await readRun(harness, conversation.id, context);
    assert.deepEqual(stored.plan, report.plan);
    assert.deepEqual(stored.admission.task, task);
    assert.deepEqual(stored.admission.checks, [check]);
    assert.deepEqual(stored.admission.requirements, intake.scenarios);
    assert.equal(stored.admission.requirementsDigest, requirementsDigest);
    assert.deepEqual(stored.admission.protectedPaths, [
      "openspec",
      checkFile,
      ".gitattributes",
      ".gitignore",
      ".pi",
    ]);
    assert.deepEqual(await readBudget(harness, conversation.id, context), report.budget);
    assert.deepEqual(stored.attempts, []);
    assert.equal(digest(stored.admission.root), original);
    assert.equal(git(stored.admission.root, "status", "--porcelain"), "");
  } finally {
    await harness.close(context);
  }

  const replay = await launch(["--resume", report.runId]).done;
  assert.equal(replay.code, 1, replay.stderr);
  assert.deepEqual(reportOf(replay.stdout), report);
  assert.equal(provider.arrivals.length, 2);
  assert.deepEqual(provider.errors, []);
  assert.equal(digest(root), original);
  assert.equal(git(root, "status", "--porcelain"), "");
  assert.equal(existsSync(join(stateDir, report.runId, "candidate-a.patch")), false);

  // Qualify the check with the production Docker runner over the actual Git bytes.
  const snapshot = join(outside, "check-input");
  cpSync(root, snapshot, { recursive: true, filter: (path) => path !== join(root, ".git") });
  const sealedRoot = realpathSync(snapshot);
  assert.equal(digest(sealedRoot), original);
  const docker = dockerIdentity(outside);
  const runner = checkDocker(outside, docker);
  const id = randomUUID();
  const owner = artifactDigest({ base, original, check });
  let container: string | undefined;
  try {
    container = createCheck(runner, id, owner, sealedRoot, check.file);
    const effective = inspectCheck(runner, container, sealedRoot, check.file);
    const observation = await executeCheck(runner, container, new AbortController().signal);
    const result = checkResult(original, check, observation);
    assert.equal(result.exitCode, 1);
    assert.equal(result.passed, false);
    assert.match(
      result.stdout,
      nextPilot ? /Missing worked repair approval example/u : /Missing worked resume example/u,
    );
    assert.doesNotMatch(result.stdout, /Missing (?:start|resume) usage/u);
    assert.equal(
      result.observations?.filter((event) => event.kind === "test" && !event.passed).length,
      1,
    );
    assert.equal(digest(sealedRoot), original);
    t.diagnostic(
      JSON.stringify({
        base,
        digest: original,
        requirementsDigest,
        planDigest: accepted.digest,
        planInvocation: accepted.binding.invocationId,
        runId: report.runId,
        docker: docker.version,
        imageId: effective.imageId,
        scenario: result.stdout,
        observations: result.observations,
        arrivals: provider.arrivals.length,
      }),
    );
  } finally {
    reconcileCheck(runner, id, owner, container);
  }
});
