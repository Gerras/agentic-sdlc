import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { IntakeStatus } from "../src/controller/intake/intake-status.js";
import { startIntake } from "../src/controller/intake/start.js";
import { requirementsIdentity } from "./bindings.js";
import { checkout, digest } from "./candidate.js";
import { CheckPhase, namedCheck } from "./check.js";
import { runDelivery } from "./durable-host.js";
import { inferenceEndpoint } from "./inference-transport.js";
import { admitPilot, requirePilotTask } from "./pilot-admission.js";
import { initializePi } from "./roles.js";
import { subscriptionRoute } from "./subscription-policy.js";
import { subscriptionProfile } from "./subscription-session.js";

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
  awaitRepairApproval?: boolean;
  maximumSubmissions?: number;
  closeSignal?: AbortSignal;
  subscriptionDelivery?: boolean;
}

const defaultSubmissionLimit = 64;

export { RunStatus as DeliveryStatus } from "./workflow-state.js";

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
  const pilot = request.subscriptionDelivery
    ? admitPilot(
        project,
        existsSync(stateDir)
          ? realpathSync(stateDir)
          : join(realpathSync(dirname(stateDir)), basename(stateDir)),
        request.revision,
        subscriptionProfile(),
        request.change,
        request.specRoot,
        request.maximumSubmissions,
        request.awaitRepairApproval,
      )
    : undefined;
  mkdirSync(stateDir, { recursive: true });
  if (!outside(project, realpathSync(stateDir))) {
    throw new Error("The run directory must be outside the project");
  }
  const directory = join(realpathSync(stateDir), runId);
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

  if (pilot) {
    if (intake.tasks.length !== 1) {
      throw new Error("Subscription pilot must have one task");
    }
    requirePilotTask(task, checks, base, root, pilot);
  }
  const endpoint = pilot
    ? subscriptionRoute.endpoint
    : inferenceEndpoint(
        (await initializePi(request.profile, request.model).catch(initializationFailure)).model
          .baseUrl,
      );
  const maximumSubmissions = request.maximumSubmissions ?? defaultSubmissionLimit;
  if (!Number.isSafeInteger(maximumSubmissions) || maximumSubmissions < 1) {
    throw new Error("Expected a positive maximum submission count");
  }
  const requirementsDigest = requirementsIdentity({
    change: request.change,
    base,
    task,
    requirements,
    artifacts,
    checks,
  });
  return runDelivery(
    directory,
    {
      runId,
      requestKey: request.requestKey,
      change: request.change,
      directory,
      project,
      root,
      base,
      original,
      task,
      requirements,
      artifacts,
      requirementsDigest,
      checks,
      protectedPaths,
      profile: pilot ? subscriptionProfile() : request.profile,
      model: pilot ? `${subscriptionRoute.provider}/${subscriptionRoute.model}` : request.model,
      endpoint,
      ...(pilot ? { pilot } : {}),
      maximumSubmissions,
      awaitRepairApproval: request.awaitRepairApproval ?? false,
    },
    undefined,
    request.closeSignal,
    request.subscriptionDelivery,
  );
}

/** Reopens the selected run by its UUID; a scoped decision can release a parked Repair. */
export async function resume(
  stateDir: string,
  runId: string,
  decision?: string,
  closeSignal?: AbortSignal,
  subscriptionDelivery = false,
) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(runId)) {
    throw new Error("Expected a Pi run UUID");
  }
  return runDelivery(
    join(realpathSync(stateDir), runId),
    undefined,
    decision,
    closeSignal,
    subscriptionDelivery,
  );
}
