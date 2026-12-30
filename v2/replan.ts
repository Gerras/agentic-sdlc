import type { PhaseHandler } from "@earendil-works/pi-durable";
import { requireArchitecture } from "./architecture.js";
import { artifactDigest } from "./bindings.js";
import { planTask, requirePlanReceipt, revisionAuthority } from "./delivery.js";
import { SignalKind, TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import type { DeliveryResult } from "./durable-result.js";
import { requireExhaustionEvidence } from "./exhaustion.js";
import { Budget, budgetSummary, ReservationStatus, readBudget } from "./inference-budget.js";
import { RoleCompletion } from "./inference-denial.js";
import { pilotBudgetedRole } from "./pilot-auth.js";
import { PlanAction, requirePlanChoice } from "./plan-choice.js";
import { parkPlan } from "./plan-decision.js";
import { replanInterruptedReason, replanProposedReason } from "./repeated-failure.js";
import { Role } from "./roles.js";
import { traversalBudget } from "./traversals.js";
import {
  DecisionKind,
  ExhaustionAction,
  OperatorDecision,
  type RunState,
  RunStatus,
  readRun,
  readTransactionalRun,
  writeRun,
} from "./workflow-state.js";

/** A single charged revision, retaining the first Plan or the proposal for sealed B. */
export interface Replan {
  invocationId: string;
  proposal?: Awaited<ReturnType<typeof planTask>>;
  previousPlan?: Awaited<ReturnType<typeof planTask>>;
}

/** Rebinds the charged checkpoint to the original gate without rewriting its evidence. */
function requireReplan(state: RunState, invocationId: string, decisionDigest?: string) {
  const decision = state.decisions.at(-1);
  const { replan } = traversalBudget(state);
  if (
    state.status !== RunStatus.Running ||
    state.pending ||
    !state.replan?.invocationId ||
    state.replan.invocationId !== invocationId ||
    state.replan.proposal ||
    replan?.used !== 1
  ) {
    throw new Error("Missing or stale replan authorization");
  }
  if (state.replan.previousPlan) {
    const previousPlan = requirePlanReceipt(state);
    const choice = requirePlanChoice(state, previousPlan, PlanAction.Revise);
    if (artifactDigest(choice) !== decisionDigest) {
      throw new Error("Plan revision decision changed after signaling");
    }
    if (
      state.implementations.length > 0 ||
      state.attempts.length > 0 ||
      state.repairs !== 0 ||
      artifactDigest(state.plan) !== artifactDigest(state.replan.previousPlan) ||
      choice.invocationId === invocationId
    ) {
      throw new Error("Missing or stale Plan revision");
    }
    const { root, original } = state.admission;
    return { root, original, evidence: { previousPlan, feedback: choice.feedback } };
  }
  if (decision?.kind !== DecisionKind.Exhaustion || decision.action !== ExhaustionAction.Replan) {
    throw new Error("Missing or stale replan authorization");
  }
  if (artifactDigest(decision) !== decisionDigest) {
    throw new Error("Review decision changed after signaling");
  }
  const { action: _action, feedback, ...pending } = decision;
  const { plan, repaired } = requireExhaustionEvidence(state, pending, true);
  return {
    root: repaired.root,
    original: repaired.candidate.digest,
    evidence: {
      previousPlan: plan,
      ...(feedback === undefined ? {} : { feedback }),
      repairCause: state.repairCause,
      candidate: repaired.candidate,
      review: repaired.review?.result,
      checks: repaired.checks.map(({ name, passed, binding }) => ({ name, passed, binding })),
    },
  };
}

/** Revises the admitted Plan before writing or proposes new steps on sealed B after Review. */
export const proposeReplan: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "replan" }>,
  DeliveryPhase,
  DeliveryResult,
  object
> = async (task, runtime, context) => {
  const { invocationId } = task.state.checkpoint;
  const state = await readRun(runtime, runtime.conversationId, context);
  const decision = state.decisions.at(-1);
  const signal =
    decision?.kind === DecisionKind.Plan || decision?.kind === DecisionKind.Exhaustion
      ? await runtime.readSignal(OperatorDecision, decision.token, context)
      : undefined;
  const decisionDigest = signal?.kind === SignalKind.Value ? signal.value.token : undefined;
  const { root, original, evidence } = requireReplan(state, invocationId, decisionDigest);
  const authority = revisionAuthority(state);
  const budget = await readBudget(runtime, runtime.conversationId, context);
  const started = budget.reservations.some(
    (item) => item.invocationId === invocationId && item.status !== ReservationStatus.Released,
  );
  const result = started
    ? undefined
    : await pilotBudgetedRole(state, runtime, context, (inputs) =>
        planTask(
          { ...inputs, root, original },
          { invocationId, evidence, ...(authority ? { authority } : {}) },
          requireArchitecture(state),
        ),
      );
  if (result && result.kind !== RoleCompletion.Completed) {
    return;
  }
  await runtime.commit(async (tx) => {
    const current = await readTransactionalRun(tx, runtime.conversationId);
    const verified = requireReplan(current, invocationId, decisionDigest);
    if (
      artifactDigest(verified.evidence) !== artifactDigest(evidence) ||
      artifactDigest(revisionAuthority(current) ?? null) !== artifactDigest(authority ?? null)
    ) {
      throw new Error("Replan inputs changed");
    }
    if (!current.replan) {
      throw new Error("Stale replan invocation");
    }
    if (result) {
      const { receipt } = result.value;
      if (
        receipt.invocationId !== invocationId ||
        receipt.role !== Role.Planner ||
        !receipt.sessionId ||
        receipt.initialMessages !== 0 ||
        receipt.tools.join() !== "read" ||
        receipt.worker.root !== root ||
        receipt.worker.writeScope.length > 0 ||
        receipt.sessionId === state.plan?.receipt.sessionId ||
        receipt.sessionId === state.architecture?.receipt.sessionId ||
        state.attempts.some(
          (attempt) =>
            receipt.sessionId === attempt.implementation.sessionId ||
            receipt.sessionId === attempt.review?.receipt.sessionId,
        )
      ) {
        throw new Error("Invalid independent replan session");
      }
      if (current.replan.previousPlan) {
        current.plan = result.value;
        const next = parkPlan(
          current,
          budgetSummary(await tx.doc(Budget, runtime.conversationId)).remaining,
        );
        await writeRun(tx, runtime.conversationId, current);
        return next;
      }
      current.replan.proposal = result.value;
    }
    current.status = RunStatus.Unverified;
    current.reason = result ? replanProposedReason : replanInterruptedReason;
    await writeRun(tx, runtime.conversationId, current);
    return {
      status: TaskStatus.Terminal,
      outcome: { status: TaskOutcomeStatus.Completed, result: null },
    };
  }, context);
};
