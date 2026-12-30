import { defineTask } from "@earendil-works/pi-durable";
import type { Acceptance } from "./acceptance.js";
import { checksPass, reviewCandidate } from "./assess.js";
import { editCandidate, requireCandidate } from "./attempt.js";
import { CheckPhase } from "./check.js";
import { type CriticalRequest, resolveCritical } from "./critical.js";
import { verifyChecks } from "./durable-check.js";
import {
  DeliveryTaskKind,
  stoppedOutcome,
  TaskOutcomeStatus,
  TaskOwner,
  TaskStatus,
} from "./durable-contract.js";
import { featureDelivery } from "./durable-feature.js";
import { planDelivery } from "./durable-plan.js";
import { RepairTask } from "./durable-repair.js";
import { finished, reviewedDelivery } from "./durable-result.js";
import { type ExhaustionRequest, parkExhaustion, resolveExhaustion } from "./exhaustion.js";
import type { FeatureBinding } from "./feature.js";
import {
  commitImplementation,
  failImplementation,
  implementationWorkspace,
  prepareImplementation,
} from "./implementation-state.js";
import { Budget, budgetSummary } from "./inference-budget.js";
import { RoleCompletion } from "./inference-denial.js";
import { pilotBudgetedRole } from "./pilot-auth.js";
import type { PlanRequest } from "./plan-choice.js";
import { resolvePlan } from "./plan-decision.js";
import { deriveRepairCause, RepairCauseKind, requireRepairCause } from "./repair-cause.js";
import { recordRepairFailure } from "./repeated-failure.js";
import { proposeReplan } from "./replan.js";
import { ReviewDecision } from "./review.js";
import { cancelledState } from "./run-control.js";
import { afterReview } from "./split-handoff.js";
import { reviewChecks } from "./split-scope.js";
import { chargeRepair, traversalBudget } from "./traversals.js";
import { RunStatus, readRun, readTransactionalRun, writeRun } from "./workflow-state.js";

/** Durable task phases own the workflow transitions, with a native child for the single Repair. */
export type DeliveryPhase =
  | { phase: "critical"; pending: CriticalRequest }
  | { phase: "plan"; architectureInvocationId?: string; criticalKey?: string }
  | { phase: "plan-decision"; pending: PlanRequest }
  | { phase: "implement"; prerequisiteDigest?: string }
  | { phase: "review-a" }
  | { phase: "accept-a" }
  | { phase: "review-b" }
  | { phase: "feature"; binding: FeatureBinding }
  | { phase: "exhaustion"; pending: ExhaustionRequest }
  | { phase: "replan"; invocationId: string };

export const DeliveryTask = defineTask<null, DeliveryPhase, Acceptance | null>({
  name: DeliveryTaskKind,
  version: 1,
  initial: () => ({ phase: "plan" }),
  phases: {
    plan: planDelivery,
    "plan-decision": resolvePlan,
    critical: resolveCritical,
    implement: async (task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      if (!state.plan) {
        throw new Error("Missing accepted Plan");
      }
      const execution = await prepareImplementation(state, runtime, context, task.restarts ?? 0);
      if (!execution) {
        await runtime.commit(() => stoppedOutcome, context);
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
      if (implemented.kind === RoleCompletion.Stopped) {
        await runtime.commit(() => stoppedOutcome, context);
        return;
      }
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
      const preReview = reviewChecks(state);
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
      const cause = plan.revision ? undefined : deriveRepairCause(state);
      await runtime.commit(async (tx) => {
        if (cause) {
          requireCandidate(first);
          const current = await readTransactionalRun(tx, runtime.conversationId);
          if (traversalBudget(current).run.remaining === 0) {
            const stopped = finished(
              state,
              null,
              "Run traversal limit reached. Developer review required before Repair.",
            );
            await writeRun(tx, runtime.conversationId, state);
            return stopped;
          }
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
          const next = afterReview(state);
          await writeRun(tx, runtime.conversationId, state);
          return next;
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
      if (cause && state.repairTask) {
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
      const terminal = passed
        ? reviewedDelivery(state)
        : finished(state, null, "Required acceptance checks failed");
      await runtime.commit(async (tx) => {
        await writeRun(tx, runtime.conversationId, state);
        return terminal;
      }, context);
      if (state.status === RunStatus.Accepted) {
        process.stderr.write(`Acceptance committed ${state.admission.runId} PID ${process.pid}\n`);
      }
    },
    "review-b": async (_task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      if (state.escalation) {
        await runtime.commit(() => stoppedOutcome, context);
        return;
      }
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
      const failure = accepted ? undefined : recordRepairFailure(state, first, repaired, plan);
      await runtime.commit(async (tx) => {
        const { remaining } = budgetSummary(await tx.doc(Budget, runtime.conversationId));
        const next = accepted
          ? reviewedDelivery(state)
          : (parkExhaustion(state, failure, remaining) ?? finished(state, null, failure ?? reason));
        await writeRun(tx, runtime.conversationId, state);
        return next;
      }, context);
      if (state.status === RunStatus.Accepted) {
        process.stderr.write(`Acceptance committed ${state.admission.runId} PID ${process.pid}\n`);
      }
    },
    feature: featureDelivery,
    exhaustion: (task, runtime, context) =>
      resolveExhaustion(runtime, task.state.checkpoint, context),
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
