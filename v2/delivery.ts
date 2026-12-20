import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { checksPass, reviewCandidate, verifyChecks } from "./assess.js";
import { type Attempt, editCandidate, requireCandidate } from "./attempt.js";
import { type AcceptedPlan, acceptPlan } from "./bindings.js";
import { checkout, digest, git } from "./candidate.js";
import { CheckPhase } from "./check.js";
import { type DeliveryInputs, invocation, invokeRole } from "./invoke.js";
import { ReviewGate, ReviewTransition } from "./review.js";
import { Role } from "./roles.js";

export const DeliveryStatus = { Accepted: "accepted", Unverified: "unverified" } as const;

/** Restores A into another isolated checkout and verifies exact bytes before handing it to Repair. */
function repairWorkspace(inputs: DeliveryInputs, previous: Attempt) {
  requireCandidate(previous);
  const patch = readFileSync(previous.patchPath);
  if (createHash("sha256").update(patch).digest("hex") !== previous.candidate.patchDigest) {
    throw new Error("Reviewed candidate patch changed");
  }
  const destination = join(inputs.directory, "candidate-repair");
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
async function planTask(inputs: DeliveryInputs) {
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

/** Delivers one approved task using explicit Plan, Implement, Verify, Review and one optional Repair. */
export async function deliver(inputs: DeliveryInputs) {
  const planning = await planTask(inputs);
  const plan: AcceptedPlan = planning.accepted;
  const gate = new ReviewGate();
  const preReview = inputs.checks.filter((check) => check.phase === CheckPhase.PreReview);
  const deferred = inputs.checks.filter((check) => check.phase === CheckPhase.Acceptance);
  const first = await editCandidate(inputs, inputs.root, plan);
  const attempts = [first];
  /** Returns the preserved report history and the final candidate's disposition. */
  function finish(accepted: boolean, reason?: string) {
    return {
      status: accepted ? DeliveryStatus.Accepted : DeliveryStatus.Unverified,
      plan: planning,
      attempts,
      repairs: attempts.length - 1,
      ...(reason ? { reason } : {}),
    };
  }

  verifyChecks(inputs, first, preReview);
  if (!checksPass(first, preReview)) {
    return finish(false, "Pre-review checks failed");
  }
  const review = await reviewCandidate(inputs, first, plan, gate);
  if (!review) {
    return finish(false, first.review?.error ?? "Review rejected");
  }
  switch (review.kind) {
    case ReviewTransition.Approved: {
      verifyChecks(inputs, first, deferred);
      requireCandidate(first);
      const accepted = checksPass(first, inputs.checks);
      return finish(accepted, accepted ? undefined : "Required acceptance checks failed");
    }
    case ReviewTransition.Exhausted:
      return finish(false, "Review repair allowance exhausted");
    case ReviewTransition.Duplicate:
      return finish(false, "Duplicate Review result has no successor");
    case ReviewTransition.Repair:
      break;
  }
  const root = repairWorkspace(inputs, first);
  const repaired = await editCandidate(inputs, root, plan, {
    previous: first,
    review: review.result,
  });
  attempts.push(repaired);
  requireCandidate(first);
  verifyChecks(inputs, repaired, inputs.checks);
  if (!checksPass(repaired, inputs.checks)) {
    return finish(false, "Repair checks failed");
  }
  const fresh = await reviewCandidate(inputs, repaired, plan, gate);
  requireCandidate(first);
  requireCandidate(repaired);
  const accepted = fresh?.kind === ReviewTransition.Approved && checksPass(repaired, inputs.checks);
  return finish(
    accepted,
    accepted ? undefined : (repaired.review?.error ?? "Repair review did not approve"),
  );
}
