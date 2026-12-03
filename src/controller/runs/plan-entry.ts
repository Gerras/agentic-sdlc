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
import { PolicyStage } from "../policy/contracts.js";
import { DeliveryEntry } from "../workflow/delivery.js";
import type { DispatchReader } from "../workflow/dispatch-state.js";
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
export function admitsSharedPlan(run: RunRecord): boolean {
  const { status, initialTaskIds } = intakeObserverInput(run).intake;
  if (status !== IntakeStatus.Ready || initialTaskIds.length === 0) {
    return false;
  }
  const policy = runPolicyStatus(run);
  const eligible = new Set(policy.eligibleTaskIds);
  if (!policy.policyPinned || !initialTaskIds.every((id) => eligible.has(id))) {
    return false;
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
  return policy.tasks.every(
    (task) => completed.has(task.id) || task.stages[0] === PolicyStage.Plan,
  );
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
  if (!admitsSharedPlan(policyRun)) {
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
