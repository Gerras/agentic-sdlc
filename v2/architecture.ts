import { relative, resolve } from "node:path";
import { RiskLevel } from "../src/controller/policy/contracts.js";
import { artifactDigest, requireBinding, roleObject } from "./bindings.js";
import { digest } from "./candidate.js";
import { type DeliveryInputs, invocation, invokeRole, type RoleReceipt } from "./invoke.js";
import { ReviewDecision } from "./review.js";
import { requireAdmissionRisk } from "./risk.js";
import { Role } from "./roles.js";
import { within } from "./worker-contract.js";
import type { RunState } from "./workflow-state.js";

/** The admitted design identity shared by the live role and its receipt validator. */
type DesignInputs = Pick<
  DeliveryInputs,
  "runId" | "requirementsDigest" | "base" | "original" | "task" | "root" | "protectedPaths"
>;

/** Binds the design decision to the original workspace and all admitted OpenSpec inputs. */
function architectureBinding(inputs: DesignInputs, id?: string) {
  return {
    ...invocation(inputs, id),
    taskId: inputs.task.id,
    base: inputs.base,
    original: inputs.original,
  };
}

/** Checks the original assistant decision and native read against the admitted task. */
function designDecision(inputs: DesignInputs, receipt: RoleReceipt) {
  const expected = architectureBinding(inputs, receipt.invocationId);
  const read = receipt.toolEvents.some((event) => {
    if (event.name !== "read" || event.error || !event.path) {
      return false;
    }
    const path = relative(inputs.root, resolve(inputs.root, event.path));
    return inputs.task.writeScope.some((grant) => within(path, grant));
  });
  if (
    !read ||
    !receipt.sessionId ||
    !receipt.invocationId ||
    receipt.role !== Role.Architect ||
    receipt.initialMessages !== 0 ||
    receipt.tools.join() !== "read" ||
    receipt.worker.writeScope.length > 0 ||
    receipt.worker.root !== inputs.root ||
    artifactDigest(receipt.worker.protectedPaths) !== artifactDigest(inputs.protectedPaths)
  ) {
    throw new Error("Missing independent Architecture read");
  }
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
export async function reviewArchitecture(inputs: DeliveryInputs) {
  const binding = architectureBinding(inputs);
  const { task, artifacts, requirements, risk, root, original } = inputs;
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
  if (digest(root) !== original) {
    throw new Error("Read-only Architecture changed the admitted candidate");
  }
  try {
    return { receipt, result: designDecision(inputs, receipt) };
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
  if (
    architecture.error ||
    artifactDigest(designDecision(admission, architecture.receipt)) !==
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
    risk.level === RiskLevel.Critical ||
    (risk.level === RiskLevel.High && (pilot || !architectureApproved(state)))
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
