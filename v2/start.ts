import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { artifactDigest, requirementsIdentity } from "./bindings.js";
import { checkout, digest } from "./candidate.js";
import { approvedDelivery, type DraftApproval } from "./draft-intake.js";
import { draftTask } from "./draft-task.js";
import { Workflow } from "./durable-contract.js";
import { databaseFile, ownRun, RunBusyError } from "./durable-host.js";
import { inferenceEndpoint } from "./inference-transport.js";
import type { OperatorInput } from "./operator-response.js";
import { routeDigest } from "./pi-model.js";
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
import { selectedTask } from "./task-view.js";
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
  approved?: Awaited<ReturnType<typeof approvedDelivery>>,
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
  const { task, risk, checks, protectedPaths, requirements, artifacts, occupied } = approved
    ? await draftTask(approved, directory, root, original)
    : await selectedTask(request, root, specRoot, base, pilot);
  if (!pilot) {
    const pi = await initializePi(profile, model).catch(initializationFailure);
    if (routeDigest(pi.model) !== modelDigest || inferenceEndpoint(pi.model.baseUrl) !== endpoint) {
      throw new Error("Admitted qualification model route changed");
    }
  }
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
    ...(approved && { draftSource: approved.source }),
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
  return { admission, saved, inherited: approved?.reservations };
}

/** Claims the same UUID once, then admits or inspects it through the existing native run owner. */
export async function start(request: StartRequest, context?: Context) {
  return startReserved(request, context);
}

/** Approves a native request once. Retries resolve its original delivery without another grant. */
export async function implementDraft(
  approval: DraftApproval,
  context: Context = BACKGROUND_CONTEXT,
) {
  const approved = await approvedDelivery(approval, context);
  return startReserved(approved.request, context, approved);
}

/** Uses one reservation and ordinary owner for both committed and privately approved changes. */
async function startReserved(
  request: StartRequest,
  context?: Context,
  approved?: Awaited<ReturnType<typeof approvedDelivery>>,
) {
  const resolved = await resolveStart(request);
  const { identity } = resolved;
  const draftDigest = approved && artifactDigest(approved.source);
  if (draftDigest) {
    identity.fingerprint = artifactDigest({ start: identity.fingerprint, draftDigest });
  }
  const reservation = await reserveStart(resolved.stateDir, {
    ...identity,
    ...(draftDigest && { draftDigest }),
  });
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
        prepare: () => prepareStart(request, resolved, directory, reservation.runId, approved),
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
