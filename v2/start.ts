import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { artifactDigest, requirementsIdentity } from "./bindings.js";
import { checkout, digest } from "./candidate.js";
import { Workflow } from "./durable-contract.js";
import { databaseFile, ownRun, RunBusyError } from "./durable-host.js";
import { inferenceEndpoint } from "./inference-transport.js";
import type { OperatorInput } from "./operator-response.js";
import { requirePilotTask } from "./pilot-admission.js";
import { readSavedPlan } from "./plan-source.js";
import { initializePi } from "./roles.js";
import type { ReservedStart } from "./run-admission.js";
import { reserveStart } from "./start-catalog.js";
import {
  initializationFailure,
  requireRunId,
  resolveStart,
  type StartRequest,
} from "./start-inputs.js";
import { readyChange, taskProfile } from "./task-view.js";
import type { Admission } from "./workflow-state.js";

export type { StartRequest } from "./start-inputs.js";
export { RunStatus as DeliveryStatus } from "./workflow-state.js";
export const StartStatus = { Busy: "busy" } as const;

/** Runs delivery once and confirms the committed outcome if the owner stopped without a report. */
async function runDelivery(
  directory: string,
  start?: ReservedStart,
  decision?: OperatorInput,
  closeSignal?: AbortSignal,
  subscriptionDelivery = false,
  context: Context = BACKGROUND_CONTEXT,
) {
  const result = await ownRun(
    directory,
    start,
    decision,
    closeSignal,
    subscriptionDelivery,
    context,
  );
  return result ?? confirmStoppedRun(directory, subscriptionDelivery, context);
}

/** Reopens for inspection only and requires a report from the stopped run without redispatch. */
async function confirmStoppedRun(
  directory: string,
  subscriptionDelivery: boolean,
  context: Context,
) {
  const observed = await ownRun(
    directory,
    undefined,
    undefined,
    undefined,
    subscriptionDelivery,
    context,
    true,
  );
  if (!observed) {
    throw new Error("Missing stopped run evidence");
  }
  return observed;
}

/** Materializes an immutable admitted candidate only while the reserved run owns its store. */
async function prepareStart(
  request: StartRequest,
  resolved: Awaited<ReturnType<typeof resolveStart>>,
  directory: string,
  runId: string,
) {
  const { identity, base, profile, model, endpoint, modelDigest, pilot, maximumSubmissions } =
    resolved;
  const { project, specRoot } = identity;
  const initial = join(directory, "candidate");
  const destination = existsSync(initial)
    ? join(directory, `candidate-admission-${randomUUID()}`)
    : initial;
  checkout(project, destination, base);
  const root = realpathSync(destination);
  const original = digest(root);
  const intake = await readyChange({
    project: root,
    specRoot,
    change: request.change,
  });
  const tasks = intake.tasks.filter((task) => !task.checked);
  if (request.taskId === undefined && tasks.length > 1) {
    throw new Error("Multiple outstanding tasks. Select one with --task <id>");
  }
  const task =
    request.taskId === undefined ? tasks[0] : tasks.find((item) => item.id === request.taskId);
  if (!task || !intake.initialTaskIds.includes(task.id)) {
    throw new Error("Select an outstanding task eligible under the approved dependencies");
  }
  const { risk, checks, protectedChecks } = taskProfile(intake, task);
  const specPath = relative(root, intake.specRoot).replaceAll("\\", "/");
  const protectedPaths = [specPath, ...protectedChecks, ".gitattributes", ".gitignore", ".pi"];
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
  if (!pilot) {
    const pi = await initializePi(profile, model).catch(initializationFailure);
    if (
      artifactDigest(pi.model) !== modelDigest ||
      inferenceEndpoint(pi.model.baseUrl) !== endpoint
    ) {
      throw new Error("Admitted qualification model route changed");
    }
  }
  const occupied = request.awaitPlanApproval
    ? { occupiedTaskIds: intake.tasks.map(({ id }) => id) }
    : {};
  const requirementsDigest = requirementsIdentity({
    ...occupied,
    risk,
    change: request.change,
    base,
    task,
    requirements,
    artifacts,
    checks,
  });
  const saved = request.fromPlan
    ? await readSavedPlan(resolved.stateDir, request.fromPlan)
    : undefined;
  const admission: Admission = {
    runId,
    requestKey: request.requestKey,
    startFingerprint: identity.fingerprint,
    storeIdentity: randomUUID(),
    ...(request.workflow === Workflow.Plan ? { planningOnly: true as const, modelDigest } : {}),
    ...(saved && { planSource: saved.source, modelDigest }),
    ...(request.expectedModelDigest && { modelDigest }),
    change: request.change,
    directory,
    project,
    root,
    base,
    original,
    task,
    ...occupied,
    requirements,
    artifacts,
    requirementsDigest,
    risk,
    checks,
    protectedPaths,
    profile,
    model,
    endpoint,
    ...(pilot ? { pilot } : {}),
    maximumSubmissions,
    traversalLimits: resolved.traversalLimits,
    awaitRepairApproval: request.awaitRepairApproval ?? false,
    ...(request.awaitPlanApproval ? { awaitPlanApproval: true as const } : {}),
    awaitExhaustionDecision: request.awaitExhaustionDecision ?? false,
  };
  return { admission, saved };
}

/** Claims the same UUID once, then admits or inspects it through the existing native run owner. */
export async function start(request: StartRequest, context?: Context) {
  const resolved = await resolveStart(request);
  const reservation = await reserveStart(resolved.stateDir, resolved.identity);
  const directory = join(resolved.stateDir, reservation.runId);
  if (reservation.storeIdentity && !existsSync(join(directory, databaseFile))) {
    throw new Error("Reserved run store is missing");
  }
  mkdirSync(directory, { recursive: true });
  if (realpathSync(directory) !== directory) {
    throw new Error("Reserved run directory is not canonical");
  }
  try {
    return await runDelivery(
      directory,
      {
        reservation,
        directory,
        prepare: () => prepareStart(request, resolved, directory, reservation.runId),
      },
      undefined,
      request.closeSignal,
      request.subscriptionDelivery,
      context,
    );
  } catch (error) {
    if (error instanceof RunBusyError) {
      return {
        runId: reservation.runId,
        status: StartStatus.Busy,
        change: request.change,
        resumeRequired: true,
      };
    }
    throw error;
  }
}

/** Resolves an existing run without allowing an operator-supplied path segment. */
function runDirectory(stateDir: string, runId: string) {
  requireRunId(runId);
  return join(realpathSync(stateDir), runId);
}

/** Inspects a local run without dispatch and releases its owner before the operator reads it. */
export function inspectLocalRun(stateDir: string, runId: string) {
  return confirmStoppedRun(runDirectory(stateDir, runId), false, BACKGROUND_CONTEXT);
}

/** Reopens the selected run by UUID and optionally resolves its current operator decision. */
export async function resume(
  stateDir: string,
  runId: string,
  decision?: OperatorInput,
  closeSignal?: AbortSignal,
  subscriptionDelivery = false,
  context?: Context,
) {
  return runDelivery(
    runDirectory(stateDir, runId),
    undefined,
    decision,
    closeSignal,
    subscriptionDelivery,
    context,
  );
}
