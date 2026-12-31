import { createHash } from "node:crypto";
import type { EffectiveScenario } from "../src/controller/intake/scenarios.js";
import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import type { NamedCheck } from "./check.js";
import { type PlanRevision, type RevisionAuthority, validateRevision } from "./plan-revision.js";
import type { TaskRisk } from "./risk.js";
import type { Admission } from "./workflow-state.js";

/** Computes a reproducible digest for a trusted, serialized workflow artifact. */
export function artifactDigest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Pins the exact task, base, risk policy, governing requirements and required check definitions. */
export function requirementsIdentity(inputs: {
  risk: TaskRisk;
  change: string;
  base: string;
  task: ReadyIntakeTask;
  occupiedTaskIds?: readonly string[];
  requirements: readonly EffectiveScenario[];
  artifacts: readonly string[];
  checks: readonly NamedCheck[];
}) {
  const { change, base, task, requirements, artifacts, checks, risk } = inputs;
  return artifactDigest({
    change,
    base,
    task,
    requirements,
    artifacts,
    checks,
    risk,
    occupiedTaskIds: inputs.occupiedTaskIds,
  });
}

/** Compares the immutable authority for two runs, excluding their distinct workspaces and keys. */
export function planInputs(admission: Admission) {
  return artifactDigest({
    project: admission.project,
    base: admission.base,
    original: admission.original,
    requirementsDigest: admission.requirementsDigest,
    protectedPaths: admission.protectedPaths,
    profile: admission.profile,
    model: admission.model,
    modelDigest: admission.modelDigest,
    endpoint: admission.endpoint,
    maximumSubmissions: admission.maximumSubmissions,
    traversalLimits: admission.traversalLimits,
  });
}

/** Identifies the approved requirements and the producing invocation within one run. */
export interface Invocation {
  runId: string;
  invocationId: string;
  requirementsDigest: string;
}

/** Pins the exact task and governing inputs expected from Plan. */
export interface PlanBinding extends Invocation {
  taskId: string;
  architectureDigest?: string;
}

/** The validated plan retains the producer and its authorized task mapping. */
export interface AcceptedPlan {
  revision?: PlanRevision;
  binding: PlanBinding;
  scenarios: readonly string[];
  writeScope: readonly string[];
  checks: readonly string[];
  steps: readonly string[];
  digest: string;
}

/** Validates objects received from a Pi role's structured final text. */
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads role JSON at the application boundary and fails closed on malformed or missing fields. */
export function roleObject(response: string | undefined, label: string) {
  try {
    const value: unknown = JSON.parse(response ?? "");
    if (record(value)) {
      return value;
    }
  } catch {
    // The caller receives a consistent diagnostic for malformed role output.
  }
  throw new Error(`Invalid ${label} JSON result`);
}

/** Ensures every required binding is present and identifies the expected producer and inputs. */
export function requireBinding(value: unknown, expected: object, label: string) {
  if (!record(value)) {
    throw new Error(`Missing ${label} binding`);
  }
  for (const [key, expectedValue] of Object.entries(expected)) {
    if (!Object.hasOwn(value, key) || value[key] !== expectedValue) {
      throw new Error(`Incompatible ${label} binding: ${key}`);
    }
  }
  if (Object.keys(value).length !== Object.keys(expected).length) {
    throw new Error(`Unexpected ${label} binding fields`);
  }
}

/** Checks the exact approved mapping including order, so a plan cannot drop or widen it. */
function requireMapping(value: unknown, expected: readonly string[], name: string) {
  if (
    !Array.isArray(value) ||
    value.length !== expected.length ||
    !expected.every((entry, index) => value[index] === entry)
  ) {
    throw new Error(`Incompatible Plan mapping: ${name}`);
  }
}

const planFields = new Set(["binding", "scenarios", "writeScope", "checks", "steps", "revision"]);

/** Accepts only the declared mapping and an explicitly authorized revision proposal. */
export function acceptPlan(
  response: string | undefined,
  binding: PlanBinding,
  task: ReadyIntakeTask,
  authority?: RevisionAuthority,
): AcceptedPlan {
  const result = roleObject(response, "Plan");
  requireBinding(result.binding, binding, "Plan");
  if (Object.keys(result).some((key) => !planFields.has(key))) {
    throw new Error("Unexpected Plan fields outside the approved task mapping");
  }
  requireMapping(result.scenarios, task.scenarios, "scenarios");
  requireMapping(result.writeScope, task.writeScope, "writeScope");
  requireMapping(result.checks, task.checks, "checks");
  if (
    !Array.isArray(result.steps) ||
    result.steps.length === 0 ||
    !result.steps.every((step): step is string => typeof step === "string" && Boolean(step.trim()))
  ) {
    throw new Error("Plan must contain actionable steps");
  }
  const plan = {
    ...(Object.hasOwn(result, "revision") && {
      revision: validateRevision(result.revision, task, authority),
    }),
    binding,
    scenarios: task.scenarios,
    writeScope: task.writeScope,
    checks: task.checks,
    steps: result.steps,
  };
  return { ...plan, digest: artifactDigest(plan) };
}

/** Revalidates the accepted Plan's input identity and sealed body before a downstream role uses it. */
export function requirePlan(plan: AcceptedPlan, expected: Omit<PlanBinding, "invocationId">) {
  const { digest, ...body } = plan;
  requireBinding(
    plan.binding,
    {
      ...expected,
      invocationId: plan.binding.invocationId,
      ...(plan.binding.architectureDigest
        ? { architectureDigest: plan.binding.architectureDigest }
        : {}),
    },
    "Accepted Plan",
  );
  if (digest !== artifactDigest(body)) {
    throw new Error("Accepted Plan digest changed");
  }
}
