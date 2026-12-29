import { realpathSync } from "node:fs";
import { join } from "node:path";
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
import { type DeliveryInputs, invocation, invokeRole } from "./invoke.js";
import { requirePilotReceipt } from "./pilot-admission.js";
import { PlanAction, requirePlanChoice } from "./plan-decision.js";
import { Role } from "./roles.js";
import type { RunState } from "./workflow-state.js";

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
  replan?: { invocationId: string; evidence: object },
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
    ...(architecture ? { architecture } : {}),
    ...(replan ? { replan: replan.evidence } : {}),
  };
  const guidance = inputs.pilot
    ? " Read v2/cli.ts once. Copy the binding object and all mapped arrays verbatim. Return raw JSON only, without Markdown fences."
    : "";
  let revision = "";
  if (replan) {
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
  return { receipt, accepted: acceptPlan(receipt.response, binding, inputs.task) };
}

/** Revalidates the original receipt against the admitted inputs before a Plan decision. */
export function requirePlanReceipt(state: RunState) {
  requireArchitecture(state);
  const { admission, plan } = state;
  if (!plan || admission.requirementsDigest !== requirementsIdentity(admission)) {
    throw new Error("Acceptance governing inputs changed");
  }
  requirePlan(plan.accepted, {
    runId: admission.runId,
    requirementsDigest: admission.requirementsDigest,
    taskId: admission.task.id,
  });
  const reparsed = acceptPlan(plan.receipt.response, plan.accepted.binding, admission.task);
  if (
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

/** Rechecks approval before a writer, Repair or acceptance can rely on this Plan. */
export function requireCurrentPlan(state: RunState) {
  const plan = requirePlanReceipt(state);
  if (state.admission.awaitPlanApproval) {
    requirePlanChoice(state, plan, PlanAction.Approve);
  }
  return plan;
}
