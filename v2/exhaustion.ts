import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type { TaskRuntime } from "@earendil-works/pi-durable";
import { verifyProducer } from "./acceptance.js";
import { artifactDigest } from "./bindings.js";
import { SignalKind, TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import type { DeliveryResult } from "./durable-result.js";
import { Budget, budgetSummary } from "./inference-budget.js";
import { recordedResponse } from "./operator-response.js";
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
  decisionVersion,
  ExhaustionAction,
  OperatorDecision,
  type RunState,
  RunStatus,
  readTransactionalRun,
  writeRun,
} from "./workflow-state.js";

/** The parent waits for a developer decision on one verified rejection of candidate B. */
export type ExhaustionRequest = ReturnType<typeof requestFor>;

/** Includes earlier approvals but excludes the response and successor of this request. */
function evidenceDigest(state: RunState, token: string): string {
  const {
    status: _status,
    pending: _pending,
    reason: _reason,
    replan: _replan,
    decisions,
    ...evidence
  } = state;
  return artifactDigest({
    ...evidence,
    decisions: decisions.filter((item) => item.token !== token),
  });
}

/** Binds the gate to the original scope, Plan, both attempts, their producers and the spent Repair. */
function requestFor(state: RunState, token: string, canReplan: boolean) {
  const { admission, workflowTask, attempts, executions } = state;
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
    version: decisionVersion,
    kind: DecisionKind.Exhaustion,
    token,
    taskId: workflowTask,
    runId: admission.runId,
    base: admission.base,
    task: admission.task.id,
    scope: admission.task.writeScope,
    scenarios: admission.requirements.map(({ id, scenario }) => ({ id, scenario })),
    requirementsDigest: admission.requirementsDigest,
    invocationId: review.binding.invocationId,
    choices: canReplan ? [ExhaustionAction.Stop, ExhaustionAction.Replan] : [ExhaustionAction.Stop],
    generation: writer.generation,
    candidateDigest: review.finding.candidateDigest,
    cause: { kind: RepairCauseKind.Review, digest: review.digest },
    evidenceDigest: evidenceDigest(state, token),
  } as const;
}

/** Parks the parent in the same transaction as the verified rejection and its evidence. */
export function parkExhaustion(state: RunState, reason: string | undefined, remaining: number) {
  if (
    !state.admission.awaitExhaustionDecision ||
    state.replan ||
    !reason ||
    state.attempts[1]?.review?.result?.decision !== ReviewDecision.ChangesRequested
  ) {
    return;
  }
  const pending = requestFor(state, randomUUID(), canOfferReplan(state, remaining));
  state.pending = pending;
  state.status = RunStatus.Waiting;
  state.reason = reason;
  return {
    status: TaskStatus.Sleeping,
    signals: [OperatorDecision.key(pending.token)],
    checkpoint: { phase: "exhaustion", pending },
  } as const;
}

/** Offers a proposal only when both traversal allowances and inference capacity remain. */
function canOfferReplan(state: RunState, remaining: number) {
  const { run, replan } = traversalBudget(state);
  return remaining > 0 && run.remaining > 0 && Boolean(replan?.remaining);
}

/** Checks the evidence and choices against the saved checkpoint before inspection or release. */
export function requireExhaustionRequest(
  state: RunState,
  pending: ExhaustionRequest,
  checkpoint: unknown,
  remaining: number,
) {
  if (
    state.status !== RunStatus.Waiting ||
    state.replan ||
    artifactDigest(state.pending ?? null) !== artifactDigest(pending) ||
    artifactDigest(checkpoint) !== artifactDigest({ phase: "exhaustion", pending })
  ) {
    throw new Error("Incompatible or stale operator decision");
  }
  requireExhaustionEvidence(state, pending, canOfferReplan(state, remaining));
}

/** Checks the action and the same request before signaling or consuming the decision. */
export function requireExhaustion(
  state: RunState,
  pending: ExhaustionRequest,
  decision: string,
  checkpoint: unknown,
  remaining: number,
) {
  const action = Object.values(ExhaustionAction).find(
    (value) => decision === `${value}:${pending.token}`,
  );
  if (!action) {
    throw new Error("Incompatible or stale operator decision");
  }
  requireExhaustionRequest(state, pending, checkpoint, remaining);
  return action;
}

/** Verifies the same sealed evidence before reusing the Review B finding. */
export function requireExhaustionEvidence(
  state: RunState,
  pending: ExhaustionRequest,
  canReplan: boolean,
) {
  if (artifactDigest(requestFor(state, pending.token, canReplan)) !== artifactDigest(pending)) {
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

/** Consumes the committed response and charges any replan with its successor checkpoint. */
export async function resolveExhaustion(
  runtime: TaskRuntime<null, DeliveryPhase, DeliveryResult, object>,
  checkpoint: Extract<DeliveryPhase, { phase: "exhaustion" }>,
  context: Context,
) {
  const { pending } = checkpoint;
  const signal = await runtime.readSignal(OperatorDecision, pending.token, context);
  if (signal?.kind !== SignalKind.Value || pending.taskId !== runtime.taskId) {
    throw new Error("Incompatible operator decision");
  }
  let scheduled = false;
  await runtime.commit(async (tx) => {
    const state = await readTransactionalRun(tx, runtime.conversationId);
    const recorded = recordedResponse(state, pending, signal.value.token);
    const { remaining } = budgetSummary(await tx.doc(Budget, runtime.conversationId));
    const action = requireExhaustion(
      state,
      pending,
      `${recorded.action}:${pending.token}`,
      checkpoint,
      remaining,
    );
    state.status = RunStatus.Unverified;
    if (action === ExhaustionAction.Replan) {
      const { replan, run } = traversalBudget(state);
      if (!replan?.remaining) {
        throw new Error("Invalid replan policy");
      }
      if (!run.remaining) {
        state.reason = exhaustedReplanReason;
      } else if (!remaining) {
        state.reason = submissionReplanReason;
      } else {
        state.replan = { invocationId: randomUUID() };
        state.status = RunStatus.Running;
        delete state.reason;
        scheduled = true;
      }
    }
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
