import type { RunRecord } from "../../store/run-store.js";
import { IntakeStatus } from "../intake/intake-status.js";
import { isRecord } from "../intake/openspec.js";
import {
  type PolicyEvent,
  projectPolicy,
  readPolicyEvent,
  readSealedRiskPolicy,
} from "../policy/routing.js";
import { storedIntake, verifiedManifest } from "./sealed-inputs.js";

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string")) {
    throw new Error(`Invalid stored policy input: ${field}`);
  }
  return value;
}

export function runPolicyStatus(
  run: RunRecord,
  inputs = verifiedManifest(run),
  proposed?: PolicyEvent,
) {
  const { manifest, manifestDigest } = inputs;
  const intake = storedIntake(run);
  const planning = intake.status === IntakeStatus.PlanningRequired;
  if (
    (!planning && intake.status !== IntakeStatus.Ready) ||
    !Array.isArray(intake.tasks) ||
    !isRecord(manifest.policy)
  ) {
    throw new Error("Invalid stored inputs for policy routing");
  }
  if (!Object.hasOwn(manifest.policy, "riskPolicy")) {
    if (run.policyEvents.length > 0 || proposed !== undefined) {
      throw new Error("Start a new run to pin a risk policy before recording decisions");
    }
    return { policyPinned: false, version: 0, eligibleTaskIds: [], tasks: [] };
  }

  const tasks = intake.tasks.map((task: unknown) => {
    if (!isRecord(task) || typeof task.id !== "string") {
      throw new Error("Invalid task in stored intake");
    }
    return {
      id: task.id,
      writeScope: strings(
        planning && task.writeScope === undefined ? [] : task.writeScope,
        "writeScope",
      ),
      checks: strings(planning && task.checks === undefined ? [] : task.checks, "checks"),
    };
  });
  const initialTaskIds = strings(intake.initialTaskIds, "initialTaskIds");
  if (planning && initialTaskIds.length > 0) {
    throw new Error("Incomplete planning cannot authorize a task");
  }
  const context = {
    runId: run.runId,
    manifestDigest,
    policy: readSealedRiskPolicy(manifest.policy.riskPolicy),
    tasks,
    initialTaskIds,
  };
  const events = run.policyEvents.map((text) => readPolicyEvent(JSON.parse(text)));
  if (proposed !== undefined) {
    events.push(proposed);
  }
  return { policyPinned: true, version: events.length, ...projectPolicy(context, events) };
}
