import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type Attempt, requireCandidate } from "./attempt.js";
import { acceptPlan } from "./bindings.js";
import { checkout, digest, git } from "./candidate.js";
import { type DeliveryInputs, invocation, invokeRole } from "./invoke.js";
import { Role } from "./roles.js";

/** Restores A into another isolated checkout and verifies exact bytes before handing it to Repair. */
export function repairWorkspace(inputs: DeliveryInputs, previous: Attempt, generation: number) {
  requireCandidate(previous);
  const patch = readFileSync(previous.patchPath);
  if (createHash("sha256").update(patch).digest("hex") !== previous.candidate.patchDigest) {
    throw new Error("Reviewed candidate patch changed");
  }
  const destination = join(inputs.directory, `candidate-repair-${generation}`);
  checkout(previous.root, destination, inputs.base);
  const root = realpathSync(destination);
  git(root, "apply", "--index", previous.patchPath);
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
  const receipt = await invokeRole(
    inputs,
    inputs.root,
    Role.Planner,
    [],
    binding.invocationId,
    `Plan this approved OpenSpec task. Read relevant files. Return JSON with the exact binding, scenarios, writeScope, checks and nonempty steps arrays. Preserve the approved mapping.\n${JSON.stringify(request)}`,
  );
  if (digest(inputs.root) !== inputs.original) {
    throw new Error("Read-only Plan changed the admitted candidate");
  }
  return { receipt, accepted: acceptPlan(receipt.response, binding, inputs.task) };
}
