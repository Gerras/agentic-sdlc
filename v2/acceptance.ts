import { requireIndependentEvidence, verifyReview } from "./acceptance-review.js";
import { checksPass } from "./assess.js";
import { type Attempt, candidatePatchPath, requireCandidate } from "./attempt.js";
import { type AcceptedPlan, artifactDigest, requireBinding } from "./bindings.js";
import { changedPaths, git, patchBytes } from "./candidate.js";
import { CheckPhase } from "./check.js";
import { requireCurrentPlan } from "./delivery.js";
import { requireFeature } from "./feature.js";
import { requirePilotReceipt } from "./pilot-admission.js";
import { type RepairCause, requireRepairCause } from "./repair-cause.js";
import { ReviewDecision } from "./review.js";
import { requireAdmissionRisk, requiresArchitecture, sealedRisk } from "./risk.js";
import { Role } from "./roles.js";
import { roleScope, splitScopes } from "./split-scope.js";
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
  repairCause?: RepairCause;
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

/** Requires the current committed producer, original patch identity and exact candidate binding. */
export function verifyProducer(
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
  const scope = roleScope(admission, plan, writer.taskId);
  requireBinding(
    attempt.candidate.binding,
    {
      runId: admission.runId,
      requirementsDigest: admission.requirementsDigest,
      invocationId: writer.invocationId,
      ...(scope && { taskId: scope.task.id }),
      ...(writer.prerequisiteDigest && { prerequisiteDigest: writer.prerequisiteDigest }),
      planInvocationId: plan.binding.invocationId,
      planDigest: plan.digest,
      ...(parent
        ? {
            parentDigest: parent.candidate.digest,
            parentInvocationId: parent.candidate.binding.invocationId,
            repairCauseKind: state.repairCause?.kind,
            repairCauseDigest: state.repairCause?.digest,
            ...(parent.review?.result && {
              reviewInvocationId: parent.review.binding.invocationId,
              reviewDigest: parent.review.result.digest,
            }),
          }
        : {}),
    },
    "Acceptance candidate",
  );
  if (admission.pilot) {
    requirePilotReceipt(attempt.implementation, admission.pilot);
  }
  requireAdmissionRisk(admission);
  const { tree, paths } = attempt.candidate;
  const actual = changedPaths(attempt.root, admission.base, tree);
  if (
    git(attempt.root, "write-tree").trim() !== tree ||
    artifactDigest(paths) !== artifactDigest(actual) ||
    sealedRisk(admission, actual)
  ) {
    throw new Error("Acceptance candidate scope or risk changed");
  }
  patchBytes(attempt.candidate);
}

/** Checks current producer, Plan, checks and Review before any final acceptance decision. */
export function verifyDelivery(state: RunState) {
  const { admission } = state;
  const plan = requireCurrentPlan(state);
  const first = state.attempts[0];
  const final = state.attempts.at(-1);
  if (
    !first ||
    !final ||
    state.escalation ||
    state.activeCheck ||
    state.authPending ||
    state.pending ||
    state.repairs > 1 ||
    state.attempts.length !== state.repairs + 1
  ) {
    throw new Error("Acceptance has incomplete delivery evidence");
  }
  if (
    state.repairs === 0 &&
    (state.repairTask || state.repairCause || state.executions.length > 0)
  ) {
    throw new Error("Acceptance contains conflicting Repair evidence");
  }
  requireCandidate(first);
  if (plan.revision) {
    const { prerequisite, digest } = verifiedPrerequisite(state);
    if (
      first.candidate.binding.prerequisiteDigest !== digest ||
      first.candidate.binding.taskId !== plan.revision.child.id ||
      first.root === prerequisite.root ||
      first.candidate.digest === prerequisite.candidate.digest
    ) {
      throw new Error("Missing or stale split child");
    }
  }
  verifyProducer(state, first, plan, state.implementations.at(-1));
  const preReview = admission.checks.filter((check) => check.phase === CheckPhase.PreReview);
  if (state.repairs === 1) {
    requireRepairCause(state);
    if (final.candidate.digest === first.candidate.digest || final.root === first.root) {
      throw new Error("Acceptance Repair lineage changed");
    }
    requireCandidate(final);
    verifyProducer(state, final, plan, state.executions.at(-1), first);
  }
  if (!checksPass(final, admission.checks)) {
    throw new Error("Acceptance lacks current passing check evidence");
  }
  verifyReview(
    state,
    final,
    plan,
    state.repairs === 1 || plan.revision ? admission.checks : preReview,
    ReviewDecision.Approved,
  );
  requireIndependentEvidence(state);
  return final;
}

/** Requires the complete applicable evidence before constructing a terminal approval. */
export function acceptanceBinding(state: RunState): Acceptance {
  const final = verifyDelivery(state);
  if (requiresArchitecture(state.admission.risk.level)) {
    requireFeature(state.admission, final);
  }
  return committedAcceptanceBinding(state);
}

/** Rechecks the scoped, verified prerequisite before the child can use its evidence. */
export function verifiedPrerequisite(state: RunState) {
  const plan = requireCurrentPlan(state);
  const { prerequisite } = state;
  const split = splitScopes(state, plan);
  if (
    !prerequisite ||
    !split.supported ||
    prerequisite.candidate.binding.taskId !== split.prerequisite.task.id
  ) {
    throw new Error("Missing or stale split prerequisite");
  }
  const writer = state.implementations.find(
    (entry) => entry.invocationId === prerequisite.candidate.binding.invocationId,
  );
  requireCandidate(prerequisite);
  verifyProducer(state, prerequisite, plan, writer);
  if (!checksPass(prerequisite, split.prerequisite.checks)) {
    throw new Error("Split prerequisite lacks its passing checks");
  }
  verifyReview(state, prerequisite, plan, split.prerequisite.checks, ReviewDecision.Approved);
  requireIndependentEvidence(state);
  const digest = artifactDigest({ prerequisite, writer });
  return { prerequisite, childId: split.child.task.id, digest };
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
    ...(state.repairCause === undefined ? {} : { repairCause: state.repairCause }),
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
    verifiedScenarios: final.feature?.scenarios?.map((item) => item.scenarioId) ?? [
      ...plan.scenarios,
    ],
  };
}
