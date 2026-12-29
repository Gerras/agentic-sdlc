import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type { TaskRuntime } from "@earendil-works/pi-durable";
import { type Acceptance, verifyProducer } from "./acceptance.js";
import { artifactDigest } from "./bindings.js";
import { SignalKind, TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import { Budget, budgetSummary } from "./inference-budget.js";
import { RepairCauseKind, requireRepairCause } from "./repair-cause.js";
import {
  exhaustedReplanReason,
  recordRepairFailure,
  submissionReplanReason,
} from "./repeated-failure.js";
import { ReviewDecision } from "./review.js";
import { traversalBudget } from "./traversals.js";
import {
  DecisionKind,
  ExhaustionAction,
  OperatorDecision,
  type PendingDecision,
  type RunState,
  RunStatus,
  readTransactionalRun,
  writeRun,
} from "./workflow-state.js";

/** The parent waits for a developer decision on one verified rejection of candidate B. */
export type ExhaustionRequest = Extract<PendingDecision, { kind: typeof DecisionKind.Exhaustion }>;

/** Binds the gate to the original scope, Plan, both attempts, their producers and the spent Repair. */
function requestFor(state: RunState, token: string): ExhaustionRequest {
  const {
    status: _status,
    pending: _pending,
    reason: _reason,
    replan: _replan,
    ...evidence
  } = state;
  const { admission, workflowTask, attempts, executions } = evidence;
  const review = attempts[1]?.review?.result;
  const writer = executions.at(-1);
  if (
    !admission.awaitExhaustionDecision ||
    admission.pilot ||
    !workflowTask ||
    attempts.length !== 2 ||
    !writer ||
    review?.decision !== ReviewDecision.ChangesRequested
  ) {
    throw new Error("Missing verified Review exhaustion");
  }
  return {
    kind: DecisionKind.Exhaustion,
    token,
    taskId: workflowTask,
    generation: writer.generation,
    candidateDigest: review.finding.candidateDigest,
    cause: { kind: RepairCauseKind.Review, digest: review.digest },
    evidenceDigest: artifactDigest(evidence),
  };
}

/** Parks the parent in the same transaction as the verified rejection and its evidence. */
export function parkExhaustion(state: RunState, reason: string | undefined) {
  if (
    !state.admission.awaitExhaustionDecision ||
    state.replan ||
    !reason ||
    state.attempts[1]?.review?.result?.decision !== ReviewDecision.ChangesRequested
  ) {
    return;
  }
  const pending = requestFor(state, randomUUID());
  state.pending = pending;
  state.status = RunStatus.Waiting;
  state.reason = reason;
  return {
    status: TaskStatus.Sleeping,
    signals: [OperatorDecision.key(pending.token)],
    checkpoint: { phase: "exhaustion", pending },
  } as const;
}

/** Rechecks the original charged cause and current rejection before signaling or consuming a decision. */
export function requireExhaustion(state: RunState, pending: ExhaustionRequest, decision: string) {
  const action = Object.values(ExhaustionAction).find(
    (value) => decision === `${value}:${pending.token}`,
  );
  if (
    state.status !== RunStatus.Waiting ||
    state.replan ||
    !action ||
    artifactDigest(state.pending ?? null) !== artifactDigest(pending)
  ) {
    throw new Error("Incompatible or stale operator decision");
  }
  requireExhaustionEvidence(state, pending);
  return action;
}

/** Verifies the same sealed evidence before reusing the Review B finding. */
export function requireExhaustionEvidence(state: RunState, pending: ExhaustionRequest) {
  if (artifactDigest(requestFor(state, pending.token)) !== artifactDigest(pending)) {
    throw new Error("Incompatible or stale operator decision");
  }
  const { first, plan } = requireRepairCause(state);
  const repaired = state.attempts[1];
  verifyProducer(state, first, plan, state.implementations.at(-1));
  if (!repaired || !recordRepairFailure(state, first, repaired, plan)) {
    throw new Error("Missing verified Review exhaustion");
  }
  return { plan, repaired };
}

/** Records the scoped decision and any replan charge and successor checkpoint together. */
export async function resolveExhaustion(
  runtime: TaskRuntime<null, DeliveryPhase, Acceptance | null, object>,
  pending: ExhaustionRequest,
  context: Context,
) {
  const signal = await runtime.readSignal(OperatorDecision, pending.token, context);
  if (signal?.kind !== SignalKind.Value || pending.taskId !== runtime.taskId) {
    throw new Error("Incompatible operator decision");
  }
  let scheduled = false;
  await runtime.commit(async (tx) => {
    const state = await readTransactionalRun(tx, runtime.conversationId);
    const action = requireExhaustion(state, pending, signal.value.token);
    state.status = RunStatus.Unverified;
    if (action === ExhaustionAction.Replan) {
      const { replan, run } = traversalBudget(state);
      if (!replan?.remaining) {
        throw new Error("Invalid replan policy");
      }
      if (!run.remaining) {
        state.reason = exhaustedReplanReason;
      } else if (!budgetSummary(await tx.doc(Budget, runtime.conversationId)).remaining) {
        state.reason = submissionReplanReason;
      } else {
        state.replan = { invocationId: randomUUID() };
        state.status = RunStatus.Running;
        delete state.reason;
        scheduled = true;
      }
    }
    state.decisions.push({ ...pending, action });
    delete state.pending;
    await writeRun(tx, runtime.conversationId, state);
    if (state.replan) {
      return {
        status: TaskStatus.Running,
        checkpoint: { phase: "replan", invocationId: state.replan.invocationId },
      };
    }
    return {
      status: TaskStatus.Terminal,
      outcome: { status: TaskOutcomeStatus.Completed, result: null },
    };
  }, context);
  if (scheduled) {
    process.stderr.write(`Replan committed PID ${process.pid}\n`);
  }
}
