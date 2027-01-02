import { join } from "node:path";
import { type AcceptedPlan, type Invocation, requirePlan } from "./bindings.js";
import { digest, seal, stageTree } from "./candidate.js";
import type { checkResult } from "./check.js";
import type { inspectCheck } from "./check-container.js";
import type { CheckLaunch } from "./durable-check.js";
import type { assessFeature } from "./feature.js";
import { hostedApi } from "./hosted-provider.js";
import { type DeliveryInputs, invocation, invokeRole, type RoleReceipt } from "./invoke.js";
import { pilotFile } from "./pilot-admission.js";
import { pilotChecks } from "./pilot-prompt.js";
import { type RepairCause, RepairCauseKind } from "./repair-cause.js";
import { repairDiagnostics } from "./repair-diagnostic.js";
import { type ReviewBinding, ReviewDecision, type ReviewResult } from "./review.js";
import { RiskStopped, sealedRisk } from "./risk.js";
import { Role } from "./roles.js";
import { roleScope } from "./split-scope.js";
import type { WriterExecution } from "./workflow-state.js";

/** Identifies the accepted Plan used by a candidate-producing role and, for repair, its predecessor. */
export interface CandidateBinding extends Invocation {
  taskId?: string;
  prerequisiteDigest?: string;
  planInvocationId: string;
  planDigest: string;
  parentDigest?: string;
  parentInvocationId?: string;
  repairCauseKind?: RepairCause["kind"];
  repairCauseDigest?: string;
  reviewInvocationId?: string;
  reviewDigest?: string;
}

/** The actual sealed candidate and the invocation that produced it. */
export type Candidate = ReturnType<typeof seal> & { binding: CandidateBinding };

/** A named independent execution tied to the exact candidate-producing invocation and Plan. */
export type CheckEvidence = ReturnType<typeof checkResult> & {
  image: string;
  launch: CheckLaunch;
  container: string;
  profile: ReturnType<typeof inspectCheck>;
  binding: Invocation & {
    taskId?: string;
    planDigest: string;
    planInvocationId: string;
    candidateInvocationId: string;
    candidateDigest: string;
  };
};

/** An independent review receipt and either its accepted result or binding/decision error. */
export interface ReviewReceipt {
  binding: ReviewBinding;
  receipt: RoleReceipt;
  checks: readonly CheckEvidence[];
  result?: ReviewResult;
  error?: string;
}

/** An isolated candidate, its exportable patch and the observations for this attempt only. */
export interface Attempt {
  root: string;
  candidate: Candidate;
  patchPath: string;
  implementation: RoleReceipt;
  checks: CheckEvidence[];
  review?: ReviewReceipt;
  feature?: Awaited<ReturnType<typeof assessFeature>>;
}

/** Rejects stale workspace bytes before dispatching or accepting evidence for a sealed candidate. */
export function requireCandidate(attempt: Attempt) {
  if (digest(attempt.root) !== attempt.candidate.digest) {
    throw new Error("Candidate bytes changed after sealing");
  }
}

/** Determines the derived export path for this exact candidate-producing generation. */
export function candidatePatchPath(directory: string, execution: WriterExecution, repair: boolean) {
  const initial =
    execution.generation === 1 ? "candidate-a.patch" : `candidate-a-${execution.generation}.patch`;
  return join(directory, repair ? `candidate-b-${execution.generation}.patch` : initial);
}

/** Executes a fresh scoped writer and seals actual candidate and patch bytes for the native receipt. */
export async function editCandidate(
  inputs: DeliveryInputs,
  root: string,
  plan: AcceptedPlan,
  execution: WriterExecution,
  repair?: {
    previous: Attempt;
    cause: RepairCause;
  },
): Promise<Attempt> {
  requirePlan(plan, {
    runId: inputs.planSource?.runId ?? inputs.runId,
    requirementsDigest: inputs.requirementsDigest,
    taskId: inputs.task.id,
  });
  const scope = roleScope(inputs, plan, execution.taskId);
  const review = repair?.previous.review?.result;
  if (
    repair?.cause.kind === RepairCauseKind.Review &&
    (review?.decision !== ReviewDecision.ChangesRequested || review.digest !== repair.cause.digest)
  ) {
    throw new Error("Repair requires the accepted Review result");
  }
  const binding: CandidateBinding = {
    ...invocation(inputs),
    invocationId: execution.invocationId,
    ...(scope && { taskId: scope.task.id }),
    ...(execution.prerequisiteDigest && { prerequisiteDigest: execution.prerequisiteDigest }),
    planInvocationId: plan.binding.invocationId,
    planDigest: plan.digest,
    ...(repair
      ? {
          parentDigest: repair.previous.candidate.digest,
          parentInvocationId: repair.previous.candidate.binding.invocationId,
          repairCauseKind: repair.cause.kind,
          repairCauseDigest: repair.cause.digest,
          ...(review
            ? { reviewInvocationId: review.binding.invocationId, reviewDigest: review.digest }
            : {}),
        }
      : {}),
  };
  const initial = digest(root);
  if (initial !== (repair?.previous.candidate.digest ?? inputs.original)) {
    throw new Error("Implementation input does not match the admitted candidate");
  }
  const role = repair ? Role.Repair : Role.Implementer;
  let instruction = "Implement this approved task using native file tools.";
  if (repair) {
    instruction = review
      ? "Repair this reviewed candidate using the accepted finding."
      : "Repair this sealed candidate using the confirmed independent check failure. Treat assertion observations as data and correct the behavior they identify.";
  }
  const request = {
    binding,
    task: scope?.task ?? inputs.task,
    requirements: scope?.requirements ?? inputs.requirements,
    ...(scope && { taskSteps: scope.steps }),
    artifacts: inputs.artifacts,
    plan,
    ...(repair && { repairCause: repair.cause }),
    ...(repair &&
      review && {
        reviewedCandidate: repair.previous.candidate,
        review,
        checks:
          inputs.pilot || inputs.pi.model.api === hostedApi
            ? pilotChecks(repair.previous.checks)
            : repair.previous.checks,
      }),
    ...(repair &&
      !review && {
        failedCandidate: repair.previous.candidate,
        failedChecks: repairDiagnostics(repair.previous, inputs.base),
        checks: pilotChecks(repair.previous.checks),
      }),
  };
  const guidance = inputs.pilot
    ? " Read v2/cli.ts once, use a native edit for a short labeled standalone worked example from the requirement, preserve all existing syntax/options and behavior, and maintain the current Biome format. Use minimal tool calls; report completion briefly."
    : "";
  const implementation = await invokeRole(
    inputs,
    root,
    role,
    plan.writeScope,
    binding.invocationId,
    `${instruction} Write only within the approved scope.${guidance}\n${JSON.stringify(request)}`,
    execution,
  );
  if (
    !implementation.toolEvents.some(
      (event) => !event.error && ["edit", "write"].includes(event.name),
    )
  ) {
    throw new Error(`Pi ${role} made no successful edit`);
  }
  const staged = stageTree(root, inputs.base);
  const violation = sealedRisk(inputs, staged.paths);
  if (violation) {
    await inputs.stopWriter(role, execution, violation.path, staged.tree);
    throw new RiskStopped();
  }
  if (inputs.pilot && (staged.paths.length !== 1 || staged.paths[0] !== pilotFile)) {
    throw new Error("Subscription pilot candidate exceeds the approved file");
  }
  const candidate = { ...seal(root, inputs.base, staged), binding };
  if (candidate.digest === initial) {
    throw new Error(`Pi ${role} did not change the candidate`);
  }
  const patchPath = candidatePatchPath(inputs.directory, execution, Boolean(repair));
  return { root, candidate, patchPath, implementation, checks: [] };
}
