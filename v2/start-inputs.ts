import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { artifactDigest } from "./bindings.js";
import { git } from "./candidate.js";
import { Workflow } from "./durable-contract.js";
import { hostedApi } from "./hosted-provider.js";
import { inferenceEndpoint } from "./inference-transport.js";
import { routeDigest } from "./pi-model.js";
import { admitPilot } from "./pilot-admission.js";
import { resolvePiModel } from "./roles.js";
import { subscriptionRoute } from "./subscription-policy.js";
import { subscriptionProfile } from "./subscription-session.js";
import { resolveTraversalLimits } from "./traversals.js";

/** Inputs explicitly selected by the operator for this single-task delivery. */
export interface StartRequest {
  workflow?: Workflow;
  fromPlan?: string;
  project: string;
  specRoot: string;
  change: string;
  taskId?: string;
  revision: string;
  requestKey: string;
  stateDir?: string;
  profile: string;
  model: string;
  /** Matches a route displayed before interactive authorization. */
  expectedModelDigest?: string;
  awaitRepairApproval?: boolean;
  awaitPlanApproval?: boolean;
  awaitExhaustionDecision?: boolean;
  maximumTraversals?: number;
  maximumSubmissions?: number;
  closeSignal?: AbortSignal;
  subscriptionDelivery?: boolean;
}

export const defaultSubmissionLimit = 64;

/** Rejects an evidence directory inside the adopting checkout. */
export function outside(project: string, path: string) {
  const rel = relative(project, path);
  return isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\");
}

/** Reports initialization errors before any session can dispatch a role. */
export function initializationFailure(error: unknown): never {
  throw new Error("Pi initialization failed", { cause: error });
}

/** Pins the local profile directory without loading credentials or model settings. */
function canonicalProfile(profile: string) {
  try {
    return realpathSync(profile);
  } catch (error) {
    return initializationFailure(error);
  }
}

/** Pins the repository, root and commit before inspection or delivery. */
export function resolveTarget(request: Pick<StartRequest, "project" | "specRoot" | "revision">) {
  const project = realpathSync(request.project);
  const base = git(
    project,
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${request.revision}^{commit}`,
  ).trim();
  const specRoot = relative(project, resolve(project, request.specRoot)).replaceAll("\\", "/");
  if (!specRoot || outside(project, resolve(project, request.specRoot))) {
    throw new Error("OpenSpec root must be inside the project");
  }
  return { project, base, specRoot };
}

/** Accepts only a native run UUID before lookup or directory access. */
export function requireRunId(runId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(runId)) {
    throw new Error("Expected a Pi run UUID");
  }
}

/** Resolves canonical inputs and the offline native route before claiming the caller's key. */
export async function resolveStart(request: StartRequest) {
  if (request.fromPlan !== undefined) {
    requireRunId(request.fromPlan);
  }
  if (
    request.fromPlan !== undefined &&
    (request.workflow === Workflow.Plan || !request.fromPlan.trim())
  ) {
    throw new Error("--from-plan requires a planning run UUID on delivery");
  }
  if (
    (request.workflow === Workflow.Plan || request.fromPlan !== undefined) &&
    (request.subscriptionDelivery ||
      request.awaitPlanApproval ||
      request.awaitRepairApproval ||
      request.awaitExhaustionDecision ||
      request.maximumTraversals !== undefined)
  ) {
    throw new Error("Saved Plans require a local start without delivery gates");
  }
  if (request.workflow !== undefined && !Object.values(Workflow).includes(request.workflow)) {
    throw new Error("Unknown workflow");
  }
  if (request.subscriptionDelivery && request.awaitPlanApproval) {
    throw new Error("Plan approval requires a local delivery start");
  }
  if (request.taskId !== undefined && (request.subscriptionDelivery || !request.taskId.trim())) {
    throw new Error("Task selection requires a local start and a nonempty task ID");
  }
  if (
    request.subscriptionDelivery &&
    (request.awaitExhaustionDecision || request.maximumTraversals !== undefined)
  ) {
    throw new Error("Exhaustion decisions require local delivery");
  }
  const traversalLimits = resolveTraversalLimits(
    Boolean(request.awaitExhaustionDecision || request.awaitPlanApproval),
    request.maximumTraversals,
  );
  if (request.requestKey.trim().length === 0) {
    throw new Error("Start requires a nonempty request key");
  }
  const { project, base, specRoot } = resolveTarget(request);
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
        specRoot,
        request.maximumSubmissions,
        request.awaitRepairApproval,
      )
    : undefined;
  const profile = pilot ? subscriptionProfile() : canonicalProfile(request.profile);
  const model = pilot ? `${subscriptionRoute.provider}/${subscriptionRoute.model}` : request.model;
  const local = pilot
    ? undefined
    : await resolvePiModel(profile, model).catch(initializationFailure);
  if (local?.api === hostedApi && (!outside(project, profile) || !request.expectedModelDigest)) {
    throw new Error("Hosted delivery requires interactive model and billing confirmation");
  }
  const endpoint = local ? inferenceEndpoint(local.baseUrl) : subscriptionRoute.endpoint;
  const modelDigest = local ? routeDigest(local) : artifactDigest(subscriptionRoute);
  const maximumSubmissions = request.maximumSubmissions ?? defaultSubmissionLimit;
  if (!Number.isSafeInteger(maximumSubmissions) || maximumSubmissions < 1) {
    throw new Error("Expected a positive maximum submission count");
  }
  if (request.expectedModelDigest !== undefined && modelDigest !== request.expectedModelDigest) {
    throw new Error("Pi initialization failed");
  }
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  if (!outside(project, realpathSync(stateDir))) {
    throw new Error("The run directory must be outside the project");
  }
  const identity = {
    ...(request.fromPlan && { fromPlan: request.fromPlan }),
    ...(request.workflow === Workflow.Plan ? { planningOnly: true as const } : {}),
    project,
    specRoot,
    change: request.change,
    requestKey: request.requestKey,
    ...(request.awaitPlanApproval ? { planTraversalLimit: traversalLimits.run } : {}),
    ...(request.awaitExhaustionDecision ? { exhaustionTraversalLimit: traversalLimits.run } : {}),
    fingerprint: artifactDigest({
      ...(request.fromPlan && { fromPlan: request.fromPlan }),
      ...(request.workflow === Workflow.Plan && { workflow: Workflow.Plan }),
      project,
      specRoot,
      change: request.change,
      taskId: request.taskId,
      base,
      profile,
      model,
      endpoint,
      modelDigest,
      pilot: pilot ?? null,
      maximumSubmissions,
      traversalLimits,
      awaitRepairApproval: request.awaitRepairApproval ?? false,
      awaitPlanApproval: request.awaitPlanApproval ?? false,
      awaitExhaustionDecision: request.awaitExhaustionDecision ?? false,
    }),
  };
  return {
    identity,
    stateDir: realpathSync(stateDir),
    base,
    profile,
    model,
    endpoint,
    modelDigest,
    pilot,
    maximumSubmissions,
    traversalLimits,
  };
}
