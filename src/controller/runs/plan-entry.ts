import { isDeepStrictEqual } from "node:util";
import { type IntakeObservation, intakeStage } from "../../adapters/intake-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import {
  type EntryDispatch,
  IntentStatus,
  type RunRecord,
  type RunStore,
} from "../../store/run-store.js";
import { IntakeStatus } from "../intake/intake-status.js";
import { isRecord } from "../intake/openspec.js";
import { readSealedRiskPolicy } from "../policy/risk.js";
import { DeliveryEntry } from "../workflow/delivery.js";
import type { DispatchReader } from "../workflow/dispatch-state.js";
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
const emptyDispatchHistory: DispatchReader = {
  readArtifact: unavailable,
  readAcceptedAttempt: unavailable,
  readImport: unavailable,
};

/** The Plan entry binds read-only inputs from the seal. Task grants govern later work. */
export async function preparePlanEntry(
  run: RunRecord,
  observation: IntakeObservation,
): Promise<EntryDispatch | undefined> {
  if (observation.status !== IntakeStatus.Ready || observation.initialTaskIds.length === 0) {
    return undefined;
  }
  const { manifest } = verifiedManifest(run);
  if (!isRecord(manifest.policy)) {
    throw new Error("Invalid sealed policy for Plan entry");
  }
  if (!Object.hasOwn(manifest.policy, "riskPolicy")) {
    return undefined;
  }
  readSealedRiskPolicy(manifest.policy.riskPolicy);

  const entryId = DeliveryEntry.Plan;
  const attemptId = `${run.intent.invocationId}:entry:${entryId}`;
  const { invocation } = await prepareRunEntry(run, entryId, attemptId, emptyDispatchHistory);
  return { entryId, invocation };
}

export async function recoverPlanEntry(store: RunStore, run: RunRecord): Promise<void> {
  const { intent } = run;
  if (intent.stage !== intakeStage || intent.status !== IntentStatus.succeeded) {
    return;
  }
  if (await store.findEntryDispatch(run.runId, intent.invocationId)) {
    return;
  }
  const { intake } = intakeObserverInput(run);
  const successor = await preparePlanEntry(run, intake);
  if (successor === undefined) {
    return;
  }
  const stored: unknown = JSON.parse(intent.resultJson);
  if (!isDeepStrictEqual(stored, { kind: RoleOutcomeKind.Succeeded, observation: intake })) {
    throw new Error("The stored intake observation does not match the sealed intake");
  }
  await store.ensureEntryDispatch(run.runId, intent.invocationId, successor);
}
