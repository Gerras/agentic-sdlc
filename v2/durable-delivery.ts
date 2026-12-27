import { defineTask } from "@earendil-works/pi-durable";
import { type Acceptance, acceptanceBinding } from "./acceptance.js";
import { checksPass, reviewCandidate } from "./assess.js";
import { editCandidate, requireCandidate } from "./attempt.js";
import { CheckPhase } from "./check.js";
import { planTask } from "./delivery.js";
import { verifyChecks } from "./durable-check.js";
import { DeliveryTaskKind, TaskOutcomeStatus, TaskOwner, TaskStatus } from "./durable-contract.js";
import { RepairTask } from "./durable-repair.js";
import { type ExhaustionRequest, parkExhaustion, resolveExhaustion } from "./exhaustion.js";
import {
  commitImplementation,
  failImplementation,
  implementationWorkspace,
  prepareImplementation,
} from "./implementation-state.js";
import { RoleCompletion } from "./inference-denial.js";
import { pilotBudgetedRole } from "./pilot-auth.js";
import { deriveRepairCause, RepairCauseKind, requireRepairCause } from "./repair-cause.js";
import { recordRepairFailure } from "./repeated-failure.js";
import { proposeReplan } from "./replan.js";
import { ReviewDecision } from "./review.js";
import { cancelledState } from "./run-control.js";
import { chargeRepair } from "./traversals.js";
import {
  type RunState,
  RunStatus,
  readRun,
  readTransactionalRun,
  writeRun,
} from "./workflow-state.js";

/** Durable task phases own the workflow transitions, with a native child for the single Repair. */
export type DeliveryPhase =
  | { phase: "plan" }
  | { phase: "implement" }
  | { phase: "review-a" }
  | { phase: "accept-a" }
  | { phase: "review-b" }
  | { phase: "exhaustion"; pending: ExhaustionRequest }
  | { phase: "replan"; invocationId: string };

/** Commits the terminal policy result alongside the evidence in the same task phase. */
function finished(state: RunState, acceptance: Acceptance | null, reason?: string) {
  state.status = acceptance ? RunStatus.Accepted : RunStatus.Unverified;
  if (reason) {
    state.reason = reason;
  }
  return {
    status: TaskStatus.Terminal,
    outcome: { status: TaskOutcomeStatus.Completed, result: acceptance },
  } as const;
}

export const DeliveryTask = defineTask<null, DeliveryPhase, Acceptance | null>({
  name: DeliveryTaskKind,
  version: 1,
  initial: () => ({ phase: "plan" }),
  phases: {
    plan: async (_task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      const planned = await pilotBudgetedRole(state, runtime, context, planTask);
      if (planned.kind !== RoleCompletion.Completed) {
        return;
      }
      state.plan = planned.value;
      await runtime.commit(async (tx) => {
        await writeRun(tx, runtime.conversationId, state);
        return { status: TaskStatus.Running, checkpoint: { phase: "implement" } };
      }, context);
    },
    implement: async (task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      if (!state.plan) {
        throw new Error("Missing accepted Plan");
      }
      const execution = await prepareImplementation(state, runtime, context, task.restarts ?? 0);
      if (!execution) {
        await runtime.commit(
          () => ({
            status: TaskStatus.Terminal,
            outcome: { status: TaskOutcomeStatus.Completed, result: null },
          }),
          context,
        );
        return;
      }
      const plan = state.plan.accepted;
      const implemented = await pilotBudgetedRole(
        state,
        runtime,
        context,
        async (inputs) => {
          const root = await implementationWorkspace(state, execution, runtime, context);
          return editCandidate(inputs, root, plan, execution);
        },
        (tx) => failImplementation(tx, runtime.conversationId, execution),
      );
      if (implemented.kind !== RoleCompletion.Completed) {
        return;
      }
      await runtime.commit(async (tx) => {
        await commitImplementation(tx, runtime.conversationId, execution, implemented.value);
        return { status: TaskStatus.Running, checkpoint: { phase: "review-a" } };
      }, context);
    },
    "review-a": async (task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      const first = state.attempts[0];
      if (!state.plan || !first) {
        throw new Error("Missing accepted Plan or candidate A");
      }
      const preReview = state.admission.checks.filter(
        (check) => check.phase === CheckPhase.PreReview,
      );
      await verifyChecks(state, first, preReview, runtime, context);
      const plan = state.plan.accepted;
      if (checksPass(first, preReview)) {
        const reviewedAttempt = await pilotBudgetedRole(state, runtime, context, (inputs) =>
          reviewCandidate(inputs, first, plan),
        );
        if (reviewedAttempt.kind !== RoleCompletion.Completed) {
          return;
        }
      }
      const approved = first.review?.result?.decision === ReviewDecision.Approved;
      const cause = deriveRepairCause(state);
      await runtime.commit(async (tx) => {
        if (cause) {
          requireCandidate(first);
          const current = await readTransactionalRun(tx, runtime.conversationId);
          state.repairs = chargeRepair(current);
          state.repairCause = cause;
          // The cause, charge and native child have a single durable commit.
          const child = await tx.createTask(RepairTask, null, {
            ownership: { kind: TaskOwner.Task, taskId: task.id },
          });
          state.repairTask = child;
          await writeRun(tx, runtime.conversationId, state);
          return {
            status: TaskStatus.Waiting,
            on: [child],
            policy: "allSettled",
            checkpoint: { phase: "review-b" },
          };
        }
        if (approved) {
          await writeRun(tx, runtime.conversationId, state);
          return { status: TaskStatus.Running, checkpoint: { phase: "accept-a" } };
        }
        const terminal = finished(
          state,
          null,
          checksPass(first, preReview)
            ? (first.review?.error ?? "Review rejected")
            : "Pre-review checks could not establish a repairable candidate failure",
        );
        await writeRun(tx, runtime.conversationId, state);
        return terminal;
      }, context);
      if (approved) {
        process.stderr.write(`Review approved ${state.admission.runId} PID ${process.pid}\n`);
      }
      if (cause) {
        // A committed boundary visible to an operator and a process-supervised recovery test.
        const observed = cause.kind === RepairCauseKind.Review ? "Review" : "Check repair";
        process.stderr.write(
          `${observed} committed ${state.admission.runId} Repair ${state.repairTask} PID ${process.pid}\n`,
        );
      }
    },
    "accept-a": async (_task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      const first = state.attempts[0];
      if (!first) {
        throw new Error("Missing candidate A");
      }
      await verifyChecks(
        state,
        first,
        state.admission.checks.filter((check) => check.phase === CheckPhase.Acceptance),
        runtime,
        context,
      );
      requireCandidate(first);
      const passed = checksPass(first, state.admission.checks);
      const acceptance = passed ? acceptanceBinding(state) : null;
      const terminal = finished(
        state,
        acceptance,
        acceptance ? undefined : "Required acceptance checks failed",
      );
      await runtime.commit(async (tx) => {
        await writeRun(tx, runtime.conversationId, state);
        return terminal;
      }, context);
      if (acceptance) {
        process.stderr.write(`Acceptance committed ${state.admission.runId} PID ${process.pid}\n`);
      }
    },
    "review-b": async (_task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      const { first, plan } = requireRepairCause(state);
      const repaired = state.attempts[1];
      if (!state.repairTask || !repaired) {
        throw new Error("Repair ended without committing a candidate");
      }
      await verifyChecks(state, repaired, state.admission.checks, runtime, context, first);
      let accepted = false;
      let reason = "Repair checks failed";
      if (checksPass(repaired, state.admission.checks)) {
        const reviewedAttempt = await pilotBudgetedRole(state, runtime, context, (inputs) =>
          reviewCandidate(inputs, repaired, plan),
        );
        if (reviewedAttempt.kind !== RoleCompletion.Completed) {
          return;
        }
        requireCandidate(first);
        requireCandidate(repaired);
        accepted =
          repaired.review?.result?.decision === ReviewDecision.Approved &&
          checksPass(repaired, state.admission.checks);
        reason = repaired.review?.error ?? "Repair review did not approve";
      }
      const acceptance = accepted ? acceptanceBinding(state) : null;
      const failure = acceptance ? undefined : recordRepairFailure(state, first, repaired, plan);
      const next =
        parkExhaustion(state, failure) ??
        finished(state, acceptance, acceptance ? undefined : (failure ?? reason));
      await runtime.commit(async (tx) => {
        await writeRun(tx, runtime.conversationId, state);
        return next;
      }, context);
      if (acceptance) {
        process.stderr.write(`Acceptance committed ${state.admission.runId} PID ${process.pid}\n`);
      }
    },
    exhaustion: (task, runtime, context) =>
      resolveExhaustion(runtime, task.state.checkpoint.pending, context),
    replan: proposeReplan,
  },
  abort: async (_task, runtime, context) => {
    const state = await readRun(runtime, runtime.conversationId, context);
    cancelledState(state);
    await runtime.commit(async (tx) => {
      await writeRun(tx, runtime.conversationId, state);
      return { status: TaskStatus.Terminal, outcome: { status: TaskOutcomeStatus.Aborted } };
    }, context);
  },
});
