import { isDeepStrictEqual } from "node:util";
import { intakeStage } from "../../adapters/intake-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import {
  type EntryDispatch,
  IntentStatus,
  type RunRecord,
  type RunStore,
} from "../../store/run-store.js";
import { IntakeStatus } from "../intake/intake-status.js";
import { isRecord } from "../intake/openspec.js";
import type { ReadyIntakeTask } from "../intake/tasks.js";
import { PolicyAction, type PolicyDecision, PolicyStage } from "../policy/contracts.js";
import { canonicalScope, scopeContains } from "../policy/policy-paths.js";
import { DeliveryEntry } from "../workflow/delivery.js";
import type { DispatchReader } from "../workflow/dispatch-state.js";
import { digestRecord } from "./manifest-digest.js";
import { runPolicyStatus } from "./run-policy.js";
import { storedIntake, verifiedManifest } from "./sealed-inputs.js";
import { prepareRunEntry } from "./stage-dispatch.js";

export function intakeObserverInput(run: RunRecord) {
  if (run.intent.stage !== intakeStage) {
    throw new Error(`No qualified fixture for stored stage '${run.intent.stage}'`);
  }
  const { status, initialTaskIds } = storedIntake(run);
  if (
    (status !== IntakeStatus.Ready && status !== IntakeStatus.PlanningRequired) ||
    !Array.isArray(initialTaskIds) ||
    !initialTaskIds.every((id): id is string => typeof id === "string")
  ) {
    throw new Error("Invalid stored input for the intake fixture");
  }
  return {
    inputDigest: verifiedManifest(run).manifestDigest,
    intake: { status, initialTaskIds },
  } as const;
}

const unavailable = () => Promise.resolve(undefined);
export const emptyDispatchHistory: DispatchReader = {
  readArtifact: unavailable,
  readAcceptedAttempt: unavailable,
  readImport: unavailable,
};

/** A shared Plan covers the whole change, including tasks whose dependencies are still open. */
function sharedPlanPolicy(run: RunRecord) {
  const { status, initialTaskIds } = intakeObserverInput(run).intake;
  if (status !== IntakeStatus.Ready || initialTaskIds.length === 0) {
    return undefined;
  }
  const policy = runPolicyStatus(run);
  const eligible = new Set(policy.eligibleTaskIds);
  if (!policy.policyPinned || !initialTaskIds.every((id) => eligible.has(id))) {
    return undefined;
  }
  const { tasks } = storedIntake(run);
  if (!Array.isArray(tasks)) {
    throw new Error("Invalid task list for Plan entry");
  }
  const completed = new Set<string>();
  for (const task of tasks) {
    if (isRecord(task) && typeof task.id === "string" && task.checked === true) {
      completed.add(task.id);
    }
  }
  const planFirst = policy.tasks.every(
    (task) => completed.has(task.id) || task.stages[0] === PolicyStage.Plan,
  );
  return planFirst ? policy : undefined;
}

/** Binds the current edit grants that cover the sealed, initially runnable task scopes. */
export function bindDeliveryGrants(run: RunRecord, tasks: readonly ReadyIntakeTask[]) {
  const policy = sharedPlanPolicy(run);
  if (policy === undefined) {
    return undefined;
  }

  const eligible = new Set(policy.eligibleTaskIds);
  const grants: { taskId: string; grant: PolicyDecision }[] = [];
  for (const task of tasks) {
    if (!eligible.has(task.id)) {
      continue;
    }
    const grant = policy.tasks.find(({ id }) => id === task.id)?.prospectiveGrant;
    const requiredScope = canonicalScope(task.writeScope, `Task ${task.id} writeScope`);
    if (
      grant?.action !== PolicyAction.Edit ||
      !requiredScope.every((path) => grant.scope.some((bound) => scopeContains(bound, path)))
    ) {
      return undefined;
    }
    grants.push({ taskId: task.id, grant });
  }
  if (grants.length !== eligible.size) {
    throw new Error("Effective Plan grants do not match the sealed tasks");
  }
  return digestRecord({ grants });
}

export async function resolvePlanEntry(
  run: RunRecord,
  existing: EntryDispatch | undefined,
): Promise<EntryDispatch | undefined> {
  if (run.intent.status !== IntentStatus.succeeded) {
    return undefined;
  }
  const { intake } = intakeObserverInput(run);
  if (intake.status !== IntakeStatus.Ready || intake.initialTaskIds.length === 0) {
    return undefined;
  }
  // Reconstruct a committed handoff against its seal. New admissions use every current decision.
  const policyRun = existing === undefined ? run : { ...run, policyEvents: [] };
  if (sharedPlanPolicy(policyRun) === undefined) {
    return undefined;
  }
  const stored: unknown = JSON.parse(run.intent.resultJson);
  if (!isDeepStrictEqual(stored, { kind: RoleOutcomeKind.Succeeded, observation: intake })) {
    throw new Error("The stored intake observation does not match the sealed intake");
  }

  const entryId = DeliveryEntry.Plan;
  const attemptId = `${run.intent.invocationId}:entry:${entryId}`;
  const { invocation } = await prepareRunEntry(run, entryId, attemptId, emptyDispatchHistory);
  return { entryId, invocation };
}

export async function recoverPlanEntry(store: RunStore, run: RunRecord) {
  const { intent } = run;
  if (intent.stage !== intakeStage || intent.status !== IntentStatus.succeeded) {
    return undefined;
  }
  return store.reconcileEntryDispatch(run.runId, intent.invocationId, resolvePlanEntry);
}
