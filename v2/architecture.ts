import { RiskLevel } from "../src/controller/policy/contracts.js";
import { requireSourceRead } from "./acceptance-review.js";
import { artifactDigest, requireBinding, roleObject } from "./bindings.js";
import { requireWorkspaceDigest } from "./candidate.js";
import { requireCriticalApproval } from "./critical.js";
import { type DeliveryInputs, invocation, invokeRole, type RoleReceipt } from "./invoke.js";
import { ReviewDecision } from "./review.js";
import { requireAdmissionRisk, requiresArchitecture } from "./risk.js";
import { Role } from "./roles.js";
import type { RunState } from "./workflow-state.js";

/** The admitted design identity shared by the live role and its receipt validator. */
type DesignInputs = Pick<
  DeliveryInputs,
  "runId" | "requirementsDigest" | "base" | "original" | "task" | "root" | "protectedPaths"
>;

/** Binds the design decision to the original workspace and all admitted OpenSpec inputs. */
function architectureBinding(inputs: DesignInputs, id?: string, criticalKey?: string) {
  return {
    ...invocation(inputs, id),
    taskId: inputs.task.id,
    base: inputs.base,
    original: inputs.original,
    ...(criticalKey ? { criticalKey } : {}),
  };
}

/** Checks the original assistant decision and native read against the admitted task. */
function designDecision(inputs: DesignInputs, receipt: RoleReceipt, criticalKey?: string) {
  const expected = architectureBinding(inputs, receipt.invocationId, criticalKey);
  requireSourceRead(
    receipt,
    Role.Architect,
    inputs.root,
    inputs.protectedPaths,
    inputs.task.writeScope,
  );
  const result = roleObject(receipt.response, "Architecture");
  requireBinding(result.binding, expected, "Architecture");
  const { decision, observation } = result;
  if (
    (decision !== ReviewDecision.Approved && decision !== ReviewDecision.ChangesRequested) ||
    typeof observation !== "string" ||
    !observation.trim() ||
    Object.keys(result).length !== 3
  ) {
    throw new Error("Invalid Architecture decision");
  }
  return { binding: expected, decision, observation };
}

/** Reviews the exact approved proposal and design before any writer or Plan can run. */
export async function reviewArchitecture(inputs: DeliveryInputs, criticalKey?: string) {
  const binding = architectureBinding(inputs, undefined, criticalKey);
  const { task, artifacts, requirements, risk, root, original } = inputs;
  requireWorkspaceDigest(root, original, "Architecture input changed before dispatch");
  const request = {
    binding,
    task,
    proposal: artifacts[0],
    design: artifacts[1],
    requirements,
    risk,
  };
  const receipt = await invokeRole(
    inputs,
    root,
    Role.Architect,
    [],
    binding.invocationId,
    `Assess this task's architecture against the proposal, design and scenarios. Read the affected source. Return JSON with exact binding, decision (approved or changes_requested) and a concrete observation about this design.\n${JSON.stringify(request)}`,
  );
  requireWorkspaceDigest(root, original, "Read-only Architecture changed the admitted candidate");
  try {
    return { receipt, result: designDecision(inputs, receipt, criticalKey) };
  } catch (error) {
    return { receipt, error: String(error) };
  }
}

/** Revalidates a claimed approval against the original inputs and native response on reopen. */
export function architectureApproved(state: RunState) {
  const { admission, architecture } = state;
  if (architecture?.result?.decision !== ReviewDecision.Approved) {
    return false;
  }
  requireAdmissionRisk(admission);
  const key =
    admission.risk.level === RiskLevel.Critical ? requireCriticalApproval(state) : undefined;
  if (
    architecture.error ||
    artifactDigest(designDecision(admission, architecture.receipt, key)) !==
      artifactDigest(architecture.result)
  ) {
    throw new Error("Architecture approval changed");
  }
  return true;
}

/** Requires the admitted design for every high-risk Plan, writer grant and receipt. */
export function requireArchitecture(state: RunState) {
  const { risk, pilot } = state.admission;
  if (
    requiresArchitecture(risk.level) &&
    (pilot || state.escalation || !architectureApproved(state))
  ) {
    throw new Error("Missing current Architecture approval");
  }
  const design = state.architecture?.result;
  if (
    state.plan &&
    state.plan.accepted.binding.architectureDigest !== (design ? artifactDigest(design) : undefined)
  ) {
    throw new Error("Plan belongs to a different Architecture decision");
  }
  return design;
}
