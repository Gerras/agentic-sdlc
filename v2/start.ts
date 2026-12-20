import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { IntakeStatus } from "../src/controller/intake/intake-status.js";
import { startIntake } from "../src/controller/intake/start.js";
import { artifactDigest } from "./bindings.js";
import { checkout, digest } from "./candidate.js";
import { CheckPhase, namedCheck } from "./check.js";
import { DeliveryStatus, deliver } from "./delivery.js";
import { initializePi } from "./roles.js";

/** Inputs explicitly selected by the operator for this single-task delivery. */
export interface StartRequest {
  project: string;
  specRoot: string;
  change: string;
  revision: string;
  requestKey: string;
  stateDir?: string;
  profile: string;
  model: string;
}

export { DeliveryStatus };

/** Rejects an evidence directory inside the adopting checkout. */
function outside(project: string, path: string) {
  const rel = relative(project, path);
  return isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\");
}

/** Reports initialization errors before any session can dispatch a role. */
function initializationFailure(error: unknown): never {
  throw new Error("Pi initialization failed", { cause: error });
}

/** Delivers one admitted task through native Pi, an independent check and digest-bound review. */
export async function start(request: StartRequest) {
  const runId = randomUUID();
  const project = realpathSync(request.project);
  const stateDir = resolve(request.stateDir ?? join(tmpdir(), "agentic-sdlc-pi"));
  if (!outside(project, stateDir)) {
    throw new Error("The run directory must be outside the project");
  }
  mkdirSync(stateDir, { recursive: true });
  if (!outside(project, realpathSync(stateDir))) {
    throw new Error("The run directory must be outside the project");
  }
  const directory = join(stateDir, runId);
  mkdirSync(directory);
  const destination = join(directory, "candidate");
  const base = checkout(project, destination, request.revision);
  const root = realpathSync(destination);
  const original = digest(root);
  const intake = await startIntake({
    project: root,
    specRoot: request.specRoot,
    change: request.change,
  });
  if (intake.status !== IntakeStatus.Ready) {
    throw new Error("The approved OpenSpec task must have complete mappings");
  }
  const tasks = intake.tasks.filter((task) => !task.checked);
  const task = tasks[0];
  if (
    tasks.length !== 1 ||
    !task ||
    !task.dependsOn.every((id) => intake.tasks.some((other) => other.id === id && other.checked)) ||
    task.checks.length === 0 ||
    task.writeScope.length === 0
  ) {
    throw new Error("Start requires exactly one outstanding approved task with a named check");
  }
  const checks = task.checks.map((name) => namedCheck(intake.specRoot, name));
  if (
    new Set(task.checks).size !== checks.length ||
    !checks.some((check) => check.phase === CheckPhase.PreReview)
  ) {
    throw new Error("Approved task requires distinct named checks and a pre-review check");
  }
  for (const check of checks) {
    readFileSync(join(root, check.file));
  }
  const specPath = relative(root, intake.specRoot).replaceAll("\\", "/");
  const protectedPaths = [
    specPath,
    ...checks.map((check) => check.file),
    ".gitattributes",
    ".gitignore",
    ".pi",
  ];
  const requirements = intake.scenarios.filter((scenario) => task.scenarios.includes(scenario.id));

  const changeDir = join(intake.specRoot, "changes", request.change);
  const artifacts = ["proposal.md", "design.md"].map((file) =>
    readFileSync(join(changeDir, file), "utf8"),
  );

  const pi = await initializePi(request.profile, request.model).catch(initializationFailure);
  const requirementsDigest = artifactDigest({
    change: request.change,
    base,
    task,
    requirements,
    artifacts,
    checks,
  });
  const delivery = await deliver({
    runId,
    directory,
    root,
    base,
    original,
    task,
    requirements,
    artifacts,
    requirementsDigest,
    checks,
    protectedPaths,
    pi,
  });
  const reportPath = join(directory, "report.json");
  const report = {
    runId,
    requestKey: request.requestKey,
    change: request.change,
    task: task.id,
    base,
    requirementsDigest,
    ...delivery,
    patchPath: delivery.attempts.at(-1)?.patchPath,
    reportPath,
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  return report;
}
