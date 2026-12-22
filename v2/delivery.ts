import { realpathSync } from "node:fs";
import { join } from "node:path";
import { type Attempt, requireCandidate } from "./attempt.js";
import { acceptPlan } from "./bindings.js";
import { applyPatch, checkout, digest, git, patchBytes } from "./candidate.js";
import { type DeliveryInputs, invocation, invokeRole } from "./invoke.js";
import { Role } from "./roles.js";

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
    throw new Error("Repair workspace does not reproduce the reviewed candidate");
  }
  return root;
}

/** Requests a read-only Pi Plan and validates its exact approved task mapping before implementation. */
export async function planTask(inputs: DeliveryInputs) {
  const binding = { ...invocation(inputs), taskId: inputs.task.id };
  const request = {
    binding,
    task: inputs.task,
    requirements: inputs.requirements,
    artifacts: inputs.artifacts,
    checks: inputs.checks,
  };
  const guidance = inputs.pilot
    ? " Read v2/cli.ts once. Copy the binding object and all mapped arrays verbatim. Return raw JSON only, without Markdown fences."
    : "";
  const receipt = await invokeRole(
    inputs,
    inputs.root,
    Role.Planner,
    [],
    binding.invocationId,
    `Plan this approved OpenSpec task. Read relevant files. Return JSON with the exact binding, scenarios, writeScope, checks and nonempty steps arrays. Preserve the approved mapping.${guidance}\n${JSON.stringify(request)}`,
  );
  if (inputs.pilot && !receipt.toolEvents.some((event) => event.name === "read" && !event.error)) {
    throw new Error("Subscription Plan made no successful file read");
  }
  if (digest(inputs.root) !== inputs.original) {
    throw new Error("Read-only Plan changed the admitted candidate");
  }
  return { receipt, accepted: acceptPlan(receipt.response, binding, inputs.task) };
}
