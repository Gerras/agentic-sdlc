import { verifyReview } from "./acceptance-review.js";
import { checksPass } from "./assess.js";
import { type Attempt, candidatePatchPath } from "./attempt.js";
import {
  type AcceptedPlan,
  acceptPlan,
  artifactDigest,
  requireBinding,
  requirementsIdentity,
  requirePlan,
} from "./bindings.js";
import { patchBytes } from "./candidate.js";
import { CheckPhase } from "./check.js";
import { requirePilotReceipt } from "./pilot-admission.js";
import { ReviewDecision } from "./review.js";
import { Role } from "./roles.js";
import {
  type RunState,
  RunStatus,
  type WriterExecution,
  WriterExecutionStatus,
} from "./workflow-state.js";

/** Compact terminal result binding the verified bytes and original evidence in the native task outcome. */
export type Acceptance = {
  runId: string;
  taskId: string;
  workflowTaskId: number;
  repairTaskId?: number;
  base: string;
  requirementsDigest: string;
  planDigest: string;
  candidateInvocationId: string;
  candidateDigest: string;
  tree: string;
  patchDigest: string;
  checkDigest: string;
  reviewInvocationId: string;
  reviewDigest: string;
  reviewReceiptDigest: string;
  evidenceDigest: string;
  verifiedScenarios: string[];
};

/** Revalidates Plan against its actual producer and approved governing inputs. */
function acceptedPlan(state: RunState) {
  const { admission } = state;
  const plan = state.plan;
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

/** Requires the current committed producer, original patch identity and exact candidate binding. */
function verifyProducer(
  state: RunState,
  attempt: Attempt,
  plan: AcceptedPlan,
  writer: WriterExecution | undefined,
  parent?: Attempt,
) {
  const { admission } = state;
  if (
    !writer ||
    writer.status !== WriterExecutionStatus.Completed ||
    writer.root !== attempt.root ||
    writer.invocationId !== attempt.implementation.invocationId ||
    attempt.implementation.role !== (parent ? Role.Repair : Role.Implementer) ||
    attempt.implementation.initialMessages !== 0 ||
    attempt.implementation.worker.root !== writer.root ||
    artifactDigest(attempt.implementation.worker.writeScope) !== artifactDigest(plan.writeScope) ||
    artifactDigest(attempt.implementation.worker.protectedPaths) !==
      artifactDigest(admission.protectedPaths) ||
    !attempt.implementation.toolEvents.some(
      (event) => !event.error && ["edit", "write"].includes(event.name),
    ) ||
    attempt.patchPath !== candidatePatchPath(admission.directory, writer, Boolean(parent))
  ) {
    throw new Error("Acceptance candidate writer changed");
  }
  requireBinding(
    attempt.candidate.binding,
    {
      runId: admission.runId,
      requirementsDigest: admission.requirementsDigest,
      invocationId: writer.invocationId,
      planInvocationId: plan.binding.invocationId,
      planDigest: plan.digest,
      ...(parent
        ? {
            parentDigest: parent.candidate.digest,
            parentInvocationId: parent.candidate.binding.invocationId,
            reviewInvocationId: parent.review?.binding.invocationId,
            reviewDigest: parent.review?.result?.digest,
          }
        : {}),
    },
    "Acceptance candidate",
  );
  if (admission.pilot) {
    requirePilotReceipt(attempt.implementation, admission.pilot);
  }
  patchBytes(attempt.candidate);
}

/** Derives the terminal binding only from current, mutually consistent observations and original approvals. */
export function acceptanceBinding(state: RunState): Acceptance {
  const { admission } = state;
  const plan = acceptedPlan(state);
  const first = state.attempts[0];
  const final = state.attempts.at(-1);
  if (
    !first ||
    !final ||
    state.activeCheck ||
    state.authPending ||
    state.pending ||
    state.repairs > 1 ||
    state.attempts.length !== state.repairs + 1
  ) {
    throw new Error("Acceptance has incomplete delivery evidence");
  }
  if (state.repairs === 0 && (state.repairTask || state.finding || state.executions.length > 0)) {
    throw new Error("Acceptance contains conflicting Repair evidence");
  }
  verifyProducer(state, first, plan, state.implementations.at(-1));
  const preReview = admission.checks.filter((check) => check.phase === CheckPhase.PreReview);
  if (state.repairs === 1) {
    const rejection = verifyReview(state, first, plan, preReview, ReviewDecision.ChangesRequested);
    if (
      !state.repairTask ||
      rejection.digest !== state.finding?.digest ||
      artifactDigest(rejection) !== artifactDigest(state.finding) ||
      final.candidate.digest === first.candidate.digest ||
      final.root === first.root
    ) {
      throw new Error("Acceptance Repair lineage changed");
    }
    verifyProducer(state, final, plan, state.executions.at(-1), first);
  }
  if (!checksPass(final, admission.checks)) {
    throw new Error("Acceptance lacks current passing check evidence");
  }
  verifyReview(
    state,
    final,
    plan,
    state.repairs === 1 ? admission.checks : preReview,
    ReviewDecision.Approved,
  );
  const sessions = [
    state.plan?.receipt.sessionId,
    ...state.attempts.flatMap((attempt) => [
      attempt.implementation.sessionId,
      attempt.review?.receipt.sessionId,
    ]),
  ];
  const invocations = state.attempts.flatMap((attempt) =>
    attempt.checks.map((check) => check.binding.invocationId),
  );
  if (
    sessions.some((id) => !id) ||
    new Set(sessions).size !== sessions.length ||
    new Set(invocations).size !== invocations.length
  ) {
    throw new Error("Acceptance reused a role session or check invocation");
  }
  return committedAcceptanceBinding(state);
}

/** Projects the original committed evidence without applying a later installed check profile or opening a workspace. */
export function committedAcceptanceBinding(state: RunState): Acceptance {
  const { admission } = state;
  const plan = state.plan?.accepted;
  const final = state.attempts.at(-1);
  const review = final?.review?.result;
  if (
    !plan ||
    !state.workflowTask ||
    !final ||
    review?.decision !== ReviewDecision.Approved ||
    state.activeCheck ||
    state.authPending ||
    state.pending
  ) {
    throw new Error("Missing committed acceptance evidence");
  }
  patchBytes(final.candidate);
  return {
    runId: admission.runId,
    taskId: admission.task.id,
    workflowTaskId: state.workflowTask,
    ...(state.repairTask === undefined ? {} : { repairTaskId: state.repairTask }),
    base: admission.base,
    requirementsDigest: admission.requirementsDigest,
    planDigest: plan.digest,
    candidateInvocationId: final.candidate.binding.invocationId,
    candidateDigest: final.candidate.digest,
    tree: final.candidate.tree,
    patchDigest: final.candidate.patchDigest,
    checkDigest: artifactDigest(final.checks),
    reviewInvocationId: review.binding.invocationId,
    reviewDigest: review.digest,
    reviewReceiptDigest: artifactDigest(final.review),
    evidenceDigest: artifactDigest({ ...state, status: RunStatus.Accepted }),
    verifiedScenarios: [...plan.scenarios],
  };
}
