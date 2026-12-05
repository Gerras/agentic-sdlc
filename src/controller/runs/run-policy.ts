import type { RunRecord } from "../../store/run-store.js";
import { IntakeStatus } from "../intake/intake-status.js";
import { isRecord } from "../intake/openspec.js";
import type { ReadyIntakeTask } from "../intake/tasks.js";
import { canonicalScope, scopeContains } from "../policy/policy-paths.js";
import {
  PolicyAction,
  type PolicyDecision,
  type PolicyEvent,
  PolicyStage,
  projectPolicy,
  readPolicyEvent,
  readSealedRiskPolicy,
} from "../policy/routing.js";
import { digestRecord } from "./manifest-digest.js";
import { storedIntake, verifiedManifest } from "./sealed-inputs.js";

/** Returns the edit grant only when it covers every path in the sealed task scope. */
export function editGrantCovering(grant: PolicyDecision | undefined, task: ReadyIntakeTask) {
  const requiredScope = canonicalScope(task.writeScope, `Task ${task.id} writeScope`);
  if (
    grant?.action !== PolicyAction.Edit ||
    !requiredScope.every((path) => grant.scope.some((bound) => scopeContains(bound, path)))
  ) {
    return undefined;
  }
  return grant;
}

/** Binds a selected fixture stage to the current task grant and sealed manifest or Git base. */
export function bindFixtureGrant(
  run: RunRecord,
  task: ReadyIntakeTask,
  stage: PolicyStage = PolicyStage.Plan,
) {
  const inputs = verifiedManifest(run);
  const { manifestDigest, baseRevision } = inputs;
  const status = runPolicyStatus(run, inputs).tasks.find(({ id }) => id === task.id);
  const grant = editGrantCovering(status?.prospectiveGrant, task);
  if (
    status?.stages[0] !== PolicyStage.Plan ||
    !status.stages.includes(stage) ||
    grant === undefined ||
    (grant.revision !== manifestDigest && grant.revision !== baseRevision)
  ) {
    return undefined;
  }
  return digestRecord({ taskId: task.id, grant });
}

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
  return {
    policyPinned: true,
    version: events.length + (proposed === undefined ? 0 : 1),
    ...projectPolicy(context, events, proposed),
  };
}
