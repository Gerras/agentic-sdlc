import type { PhaseHandler } from "@earendil-works/pi-durable";
import type { Acceptance } from "./acceptance.js";
import { requireArchitecture } from "./architecture.js";
import { planTask } from "./delivery.js";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import { requireExhaustionEvidence } from "./exhaustion.js";
import { ReservationStatus, readBudget } from "./inference-budget.js";
import { RoleCompletion } from "./inference-denial.js";
import { pilotBudgetedRole } from "./pilot-auth.js";
import { replanInterruptedReason, replanProposedReason } from "./repeated-failure.js";
import { Role } from "./roles.js";
import { traversalBudget } from "./traversals.js";
import {
  DecisionKind,
  ExhaustionAction,
  type RunState,
  RunStatus,
  readRun,
  readTransactionalRun,
  writeRun,
} from "./workflow-state.js";

/** Rebinds the charged checkpoint to the original gate without rewriting its evidence. */
function requireReplan(state: RunState, invocationId: string) {
  const decision = state.decisions.at(-1);
  const { replan } = traversalBudget(state);
  if (
    state.status !== RunStatus.Running ||
    state.pending ||
    !state.replan?.invocationId ||
    state.replan.invocationId !== invocationId ||
    state.replan.proposal ||
    replan?.used !== 1 ||
    decision?.kind !== DecisionKind.Exhaustion ||
    decision.action !== ExhaustionAction.Replan
  ) {
    throw new Error("Missing or stale replan authorization");
  }
  const { action: _action, ...pending } = decision;
  const { plan, repaired } = requireExhaustionEvidence(
    { ...state, decisions: state.decisions.slice(0, -1) },
    pending,
  );
  return { plan, repaired };
}

/** Proposes a revision on sealed B, leaving the original Plan and both attempts intact. */
export const proposeReplan: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "replan" }>,
  DeliveryPhase,
  Acceptance | null,
  object
> = async (task, runtime, context) => {
  const { invocationId } = task.state.checkpoint;
  const state = await readRun(runtime, runtime.conversationId, context);
  const { plan, repaired } = requireReplan(state, invocationId);
  const budget = await readBudget(runtime, runtime.conversationId, context);
  const started = budget.reservations.some(
    (item) => item.invocationId === invocationId && item.status !== ReservationStatus.Released,
  );
  const result = started
    ? undefined
    : await pilotBudgetedRole(state, runtime, context, (inputs) =>
        planTask(
          { ...inputs, root: repaired.root, original: repaired.candidate.digest },
          {
            invocationId,
            evidence: {
              previousPlan: plan,
              repairCause: state.repairCause,
              candidate: repaired.candidate,
              review: repaired.review?.result,
              checks: repaired.checks.map(({ name, passed, binding }) => ({
                name,
                passed,
                binding,
              })),
            },
          },
          requireArchitecture(state),
        ),
      );
  if (result && result.kind !== RoleCompletion.Completed) {
    return;
  }
  await runtime.commit(async (tx) => {
    const current = await readTransactionalRun(tx, runtime.conversationId);
    requireReplan(current, invocationId);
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
        receipt.worker.root !== repaired.root ||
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
