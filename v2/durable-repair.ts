import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineTask } from "@earendil-works/pi-durable";
import { editCandidate, requireCandidate } from "./attempt.js";
import { digest } from "./candidate.js";
import { repairWorkspace } from "./delivery.js";
import { SignalKind, TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { budgetedRole } from "./inference-denial.js";
import { deliveryInputs } from "./invoke.js";
import {
  commitRepair,
  DecisionKind,
  failRepair,
  OperatorDecision,
  type PendingDecision,
  type RepairExecution,
  RepairExecutionStatus,
  RunStatus,
  readRun,
  requireRepairWriter,
  reviewed,
  writeRun,
} from "./workflow-state.js";

/** Native Repair phases isolate each SDK effect between a durable identity and receipt. */
type RepairPhase =
  | { phase: "prepare" }
  | { phase: "effect"; execution: RepairExecution }
  | { phase: "decision"; pending: PendingDecision };

export const RepairTask = defineTask<null, RepairPhase, null>({
  name: "sdlc.repair",
  version: 1,
  initial: () => ({ phase: "prepare" }),
  phases: {
    prepare: async (task, runtime, context) => {
      const state = await readRun(runtime, runtime.conversationId, context);
      const { first, finding } = reviewed(state);
      const generation = (state.executions.at(-1)?.generation ?? 0) + 1;
      if (state.admission.awaitRepairApproval && state.decisions.length === 0) {
        const pending: PendingDecision = {
          token: randomUUID(),
          taskId: task.id,
          candidateDigest: first.candidate.digest,
          reviewDigest: finding.digest,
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
      const execution: RepairExecution = {
        generation,
        invocationId: randomUUID(),
        root: join(state.admission.directory, `candidate-repair-${generation}`),
        status: RepairExecutionStatus.Running,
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
      const execution = task.state.checkpoint.execution;
      const { first, plan, finding } = reviewed(state);
      requireRepairWriter(state, execution);
      // A generation-specific native memo is committed before any external effect. Its
      // presence makes a replay uncertain even if the private workspace was removed.
      const effectKey = `sdk-effect:${execution.invocationId}`;
      const started = await runtime.memo<boolean>(effectKey, context);
      if (started !== undefined || existsSync(execution.root)) {
        const pending: PendingDecision = {
          token: randomUUID(),
          taskId: task.id,
          candidateDigest: first.candidate.digest,
          reviewDigest: finding.digest,
          generation: execution.generation,
          kind: DecisionKind.RetryRepair,
        };
        const current = state.executions.at(-1);
        if (!current) {
          throw new Error("Missing interrupted Repair execution");
        }
        current.status = RepairExecutionStatus.Interrupted;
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
      await runtime.memo(effectKey, true, context);
      const inputs = await deliveryInputs(state.admission, runtime, context);
      const root = repairWorkspace(inputs, first, execution.generation);
      const edited = await budgetedRole(
        runtime,
        context,
        () =>
          editCandidate(inputs, root, plan, {
            generation: execution.generation,
            invocationId: execution.invocationId,
            previous: first,
            review: finding,
          }),
        (tx) => failRepair(tx, runtime.conversationId, execution),
      );
      if (!edited) {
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
      if (
        decision?.kind !== SignalKind.Value ||
        decision.value.token !== pending.token ||
        state.pending?.token !== pending.token
      ) {
        throw new Error("Incompatible operator decision");
      }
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
