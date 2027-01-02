import { realpathSync } from "node:fs";
import { join } from "node:path";
import { requireSourceRead } from "./acceptance-review.js";
import { requireArchitecture } from "./architecture.js";
import { type Attempt, requireCandidate } from "./attempt.js";
import { acceptPlan, artifactDigest, requirementsIdentity, requirePlan } from "./bindings.js";
import {
  applyPatch,
  checkout,
  digest,
  git,
  patchBytes,
  requireWorkspaceDigest,
} from "./candidate.js";
import type { BudgetState } from "./inference-budget.js";
import { type DeliveryInputs, invocation, invokeRole } from "./invoke.js";
import { requirePilotReceipt } from "./pilot-admission.js";
import { plannedVersion, planProducer } from "./plan-binding.js";
import { PlanAction, requirePlanChoice } from "./plan-choice.js";
import type { RevisionAuthority } from "./plan-revision.js";
import { requireAdmissionRisk, requiresArchitecture } from "./risk.js";
import { Role } from "./roles.js";
import { requireTraversalLimits } from "./traversals.js";
import type { Admission, RunState } from "./workflow-state.js";

/** Restores A from committed patch bytes in a separate checkout and verifies its exact digest and tree. */
export function repairWorkspace(inputs: DeliveryInputs, previous: Attempt, generation: number) {
  requireCandidate(previous);
  const patch = patchBytes(previous.candidate);
  const destination = join(inputs.directory, `candidate-repair-${generation}`);
  checkout(previous.root, destination, inputs.base);
  const root = realpathSync(destination);
  applyPatch(root, patch);
  if (
    digest(root) !== previous.candidate.digest ||
    git(root, "write-tree").trim() !== previous.candidate.tree
  ) {
    throw new Error("Repair workspace does not reproduce the sealed candidate");
  }
  return root;
}

/** Requests a read-only Pi Plan with the exact approved mapping and any committed replan evidence. */
export async function planTask(
  inputs: DeliveryInputs,
  replan?: { invocationId: string; evidence: object; authority?: RevisionAuthority },
  architecture?: ReturnType<typeof requireArchitecture>,
) {
  requireWorkspaceDigest(inputs.root, inputs.original, "Plan input changed before dispatch");
  const binding = {
    ...invocation(inputs, replan?.invocationId),
    taskId: inputs.task.id,
    ...(architecture ? { architectureDigest: artifactDigest(architecture) } : {}),
  };
  const request = {
    binding,
    task: inputs.task,
    requirements: inputs.requirements,
    artifacts: inputs.artifacts,
    checks: inputs.checks,
    ...(inputs.draftSource && { approvedSteps: inputs.draftSource.steps }),
    ...(architecture ? { architecture } : {}),
    ...(replan ? { replan: replan.evidence } : {}),
  };
  const guidance = inputs.pilot
    ? " Read v2/cli.ts once. Copy the binding object and all mapped arrays verbatim. Return raw JSON only, without Markdown fences."
    : "";
  let revision = inputs.draftSource
    ? " Copy approvedSteps verbatim into steps. Use only the exact task arrays and binding. Return raw JSON."
    : "";
  if (replan?.authority) {
    revision =
      " To propose a split, include revision with parentInvocationId, parentPlanDigest, prerequisite {scenarios, checks} and child {id, sourceTaskId, dependsOn, scenarios, checks, writeScope, steps}. Copy the prior Plan identity and source task exactly. Partition all scenarios and checks, keep the same scope and make the new child depend only on the source. Top-level steps describe the prerequisite. A split requires separate developer approval before implementation.";
  } else if (replan) {
    revision =
      " Propose revised steps using the supplied evidence. The original task, checks and scope remain fixed.";
  }
  const receipt = await invokeRole(
    inputs,
    inputs.root,
    Role.Planner,
    [],
    binding.invocationId,
    `Plan this approved OpenSpec task. Read relevant files. Return JSON with the exact binding, scenarios, writeScope, checks and nonempty steps arrays. Preserve the approved mapping.${guidance}${revision}\n${JSON.stringify(request)}`,
  );
  if (inputs.pilot && !receipt.toolEvents.some((event) => event.name === "read" && !event.error)) {
    throw new Error("Subscription Plan made no successful file read");
  }
  requireWorkspaceDigest(
    inputs.root,
    inputs.original,
    "Read-only Plan changed the admitted candidate",
  );
  return {
    receipt,
    accepted: acceptPlan(receipt.response, binding, inputs.task, replan?.authority),
  };
}

/** Binds proposal validation to the charged, local pre-writer revision and its exact decision. */
export function revisionAuthority(state: RunState): RevisionAuthority | undefined {
  const { admission, replan } = state;
  const previous = replan?.previousPlan;
  if (!previous || !admission.awaitPlanApproval || admission.pilot || !admission.occupiedTaskIds) {
    return;
  }
  const parent = validateReceipt(state, previous);
  const choice = requirePlanChoice(state, parent, PlanAction.Revise);
  return {
    parentInvocationId: parent.binding.invocationId,
    parentPlanDigest: parent.digest,
    decisionDigest: artifactDigest(choice),
    occupiedTaskIds: admission.occupiedTaskIds,
    risk: admission.risk,
  };
}

/** Rechecks the actual producer and body for either the original or the proposed Plan. */
function validateReceipt(
  state: RunState,
  plan: NonNullable<RunState["plan"]>,
  authority?: RevisionAuthority,
) {
  const { admission } = state;
  const runId = planProducer(admission, plan);
  if (admission.requirementsDigest !== requirementsIdentity(admission)) {
    throw new Error("Acceptance governing inputs changed");
  }
  requirePlan(plan.accepted, {
    runId,
    requirementsDigest: admission.requirementsDigest,
    taskId: admission.task.id,
  });
  const reparsed = acceptPlan(
    plan.receipt.response,
    plan.accepted.binding,
    admission.task,
    authority,
  );
  if (
    (admission.draftSource &&
      artifactDigest(reparsed.steps) !== artifactDigest(admission.draftSource.steps)) ||
    plan.receipt.role !== Role.Planner ||
    plan.receipt.invocationId !== plan.accepted.binding.invocationId ||
    plan.receipt.initialMessages !== 0 ||
    artifactDigest(reparsed) !== artifactDigest(plan.accepted)
  ) {
    throw new Error("Acceptance Plan receipt changed");
  }
  if (admission.pilot) {
    requirePilotReceipt(plan.receipt, admission.pilot);
  }
  return plan.accepted;
}

/** Validates the retained parent before using its decision to authorize a revision. */
export function requirePlanReceipt(state: RunState) {
  requireArchitecture(state);
  const { plan } = state;
  if (!plan) {
    throw new Error("Acceptance governing inputs changed");
  }
  return validateReceipt(
    state,
    plan,
    plan.accepted.revision ? revisionAuthority(state) : undefined,
  );
}

/** Limits reusable planning to local admissions with no delivery decisions or elevated grants. */
export function requirePlanningScope(admission: Admission) {
  requireAdmissionRisk(admission);
  requireTraversalLimits(admission);
  if (
    admission.pilot ||
    admission.awaitPlanApproval ||
    admission.awaitRepairApproval ||
    admission.awaitExhaustionDecision ||
    requiresArchitecture(admission.risk.level)
  ) {
    throw new Error("Saved Plans require local low or medium risk without delivery gates");
  }
}

/** Seals the precise native Plan and its spend, distinct from verified delivery evidence. */
export function plannedResult(state: RunState, budget: BudgetState) {
  const { admission, plan } = state;
  requirePlanningScope(admission);
  if (
    !admission.planningOnly ||
    !admission.modelDigest ||
    budget.maximumSubmissions !== admission.maximumSubmissions ||
    !state.workflowTask ||
    !plan ||
    state.implementations.length > 0 ||
    state.attempts.length > 0 ||
    state.decisions.length > 0 ||
    state.pending ||
    state.replan ||
    state.repairs ||
    state.repairTask ||
    state.activeCheck ||
    state.architecture ||
    state.prerequisite ||
    state.escalation
  ) {
    throw new Error("Invalid planning-only evidence");
  }
  const accepted = requirePlanReceipt(state);
  requireSourceRead(plan.receipt, Role.Planner, admission.root, admission.protectedPaths, ["."]);
  return {
    version: plannedVersion(),
    runId: admission.runId,
    planDigest: accepted.digest,
    invocationId: accepted.binding.invocationId,
    evidenceDigest: artifactDigest({
      state,
      maximumSubmissions: budget.maximumSubmissions,
      reservations: budget.reservations,
    }),
  };
}

/** Rechecks approval before a writer, Repair or acceptance can rely on this Plan. */
export function requireCurrentPlan(state: RunState) {
  if (state.admission.planningOnly) {
    throw new Error("Planning-only runs cannot release a writer");
  }
  const plan = requirePlanReceipt(state);
  if (state.admission.awaitPlanApproval) {
    requirePlanChoice(state, plan, PlanAction.Approve);
  }
  return plan;
}
