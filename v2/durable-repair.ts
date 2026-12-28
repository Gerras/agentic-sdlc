import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineTask } from "@earendil-works/pi-durable";
import { editCandidate, requireCandidate } from "./attempt.js";
import { artifactDigest } from "./bindings.js";
import { digest } from "./candidate.js";
import { repairWorkspace } from "./delivery.js";
import {
  RepairTaskKind,
  SignalKind,
  stoppedOutcome,
  TaskOutcomeStatus,
  TaskStatus,
} from "./durable-contract.js";
import { budgetedRole, RoleCompletion } from "./inference-denial.js";
import { deliveryInputs } from "./invoke.js";
import { preparePilotRole } from "./pilot-auth.js";
import { requireRepairCause } from "./repair-cause.js";
import {
  type CandidateDecision,
  commitRepair,
  DecisionKind,
  failRepair,
  OperatorDecision,
  RunStatus,
  readRun,
  requireWriter,
  type WriterExecution,
  WriterExecutionStatus,
  writeRun,
} from "./workflow-state.js";

/** Native Repair phases isolate each SDK effect between a durable identity and receipt. */
type RepairPhase =
  | { phase: "prepare" }
  | { phase: "effect"; execution: WriterExecution }
  | { phase: "decision"; pending: CandidateDecision };

export const RepairTask = defineTask<null, RepairPhase, null>({
  name: RepairTaskKind,
  version: 1,
  initial: () => ({ phase: "prepare" }),
  phases: {
    prepare: async (task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      const { first, cause } = requireRepairCause(state, task.id);
      const generation = (state.executions.at(-1)?.generation ?? 0) + 1;
      if (
        state.admission.awaitRepairApproval &&
        !state.decisions.some((item) => item.kind === DecisionKind.ApproveRepair)
      ) {
        const pending: CandidateDecision = {
          token: randomUUID(),
          taskId: task.id,
          candidateDigest: first.candidate.digest,
          cause,
          generation,
          kind: DecisionKind.ApproveRepair,
        };
        state.pending = pending;
        state.status = RunStatus.Waiting;
        await runtime.commit(async (tx) => {
          await writeRun(tx, runtime.conversationId, state);
          return {
            status: TaskStatus.Sleeping,
            signals: [OperatorDecision.key(pending.token)],
            checkpoint: { phase: "decision", pending },
          };
        }, context);
        return;
      }
      const execution: WriterExecution = {
        generation,
        invocationId: randomUUID(),
        root: join(state.admission.directory, `candidate-repair-${generation}`),
        status: WriterExecutionStatus.Running,
      };
      state.executions.push(execution);
      state.status = RunStatus.Running;
      await runtime.commit(async (tx) => {
        await writeRun(tx, runtime.conversationId, state);
        return { status: TaskStatus.Running, checkpoint: { phase: "effect", execution } };
      }, context);
    },
    effect: async (task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      if (state.escalation) {
        await runtime.commit(() => stoppedOutcome, context);
        return;
      }
      const execution = task.state.checkpoint.execution;
      const { first, plan, cause } = requireRepairCause(state, task.id);
      requireWriter(state.executions.at(-1), execution, "Repair");
      // A generation-specific native memo is committed before any external effect. Its
      // presence makes a replay uncertain even if the private workspace was removed.
      const effectKey = `sdk-effect:${execution.invocationId}`;
      const started = await runtime.memo<boolean>(effectKey, context);
      if (started !== undefined || existsSync(execution.root)) {
        const pending: CandidateDecision = {
          token: randomUUID(),
          taskId: task.id,
          candidateDigest: first.candidate.digest,
          cause,
          generation: execution.generation,
          kind: DecisionKind.RetryRepair,
        };
        const current = state.executions.at(-1);
        if (!current) {
          throw new Error("Missing interrupted Repair execution");
        }
        current.status = WriterExecutionStatus.Interrupted;
        current.restartCount = task.restarts ?? 0;
        current.effectStarted = started === true;
        try {
          current.observedDigest = digest(execution.root);
        } catch (error) {
          current.observationError = String(error);
        }
        state.pending = pending;
        state.status = RunStatus.Interrupted;
        await runtime.commit(async (tx) => {
          await writeRun(tx, runtime.conversationId, state);
          return {
            status: TaskStatus.Sleeping,
            signals: [OperatorDecision.key(pending.token)],
            checkpoint: { phase: "decision", pending },
          };
        }, context);
        return;
      }
      requireCandidate(first);
      const prepared = await preparePilotRole(state, runtime, context);
      if (prepared === null) {
        return;
      }
      await runtime.memo(effectKey, true, context);
      const edited = await budgetedRole(
        runtime,
        context,
        async () => {
          const inputs = await deliveryInputs(state.admission, runtime, context, prepared);
          const root = repairWorkspace(inputs, first, execution.generation);
          return editCandidate(inputs, root, plan, execution, {
            previous: first,
            cause,
          });
        },
        (tx) => failRepair(tx, runtime.conversationId, execution),
      );
      if (edited.kind === RoleCompletion.Stopped) {
        await runtime.commit(() => stoppedOutcome, context);
        return;
      }
      if (edited.kind !== RoleCompletion.Completed) {
        return;
      }
      const result = edited.value;
      requireCandidate(first);
      await runtime.commit(async (tx) => {
        await commitRepair(tx, runtime.conversationId, execution, result);
        return {
          status: TaskStatus.Terminal,
          outcome: { status: TaskOutcomeStatus.Completed, result: null },
        };
      }, context);
    },
    decision: async (task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      const pending = task.state.checkpoint.pending;
      const decision = await runtime.readSignal(OperatorDecision, pending.token, context);
      const { first, cause } = requireRepairCause(state, task.id);
      if (
        decision?.kind !== SignalKind.Value ||
        decision.value.token !== pending.token ||
        artifactDigest(state.pending ?? null) !== artifactDigest(pending) ||
        pending.taskId !== task.id ||
        pending.candidateDigest !== first.candidate.digest ||
        artifactDigest(pending.cause) !== artifactDigest(cause)
      ) {
        throw new Error("Incompatible operator decision");
      }
      requireCandidate(first);
      state.decisions.push(pending);
      delete state.pending;
      state.status = RunStatus.Running;
      await runtime.commit(async (tx) => {
        await writeRun(tx, runtime.conversationId, state);
        return { status: TaskStatus.Running, checkpoint: { phase: "prepare" } };
      }, context);
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(
      () => ({ status: TaskStatus.Terminal, outcome: { status: TaskOutcomeStatus.Aborted } }),
      context,
    ),
});
