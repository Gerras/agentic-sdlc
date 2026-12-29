import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskId, TaskRuntime, Tx } from "@earendil-works/pi-durable";
import { SignalKind, TaskStatus } from "./durable-contract.js";
import { readBudget } from "./inference-budget.js";
import { budgetedRole, RoleCompletion } from "./inference-denial.js";
import { type DeliveryInputs, deliveryInputs } from "./invoke.js";
import type { OperatorInput } from "./operator-response.js";
import type { initializePi } from "./roles.js";
import { initializeSubscription, type SubscriptionBlock } from "./subscription-session.js";
import { ProbeRetry } from "./subscription-task.js";
import { type RunState, RunStatus, readTransactionalRun, writeRun } from "./workflow-state.js";

/** Native SDK profile already authorized for this phase, so dispatch need not resolve it again. */
type Prepared = Awaited<ReturnType<typeof initializePi>>;

/** A native sleeping subscription phase waits for reauthentication on its own private signal. */
export interface PendingAuthentication {
  token: string;
  taskId: TaskId;
  phase: string;
  blocker: SubscriptionBlock;
}

/** Prepares only the live route. A null result is a committed auth pause; undefined preserves the controlled or exhausted path. */
export async function preparePilotRole<S extends { phase: string }, R>(
  state: RunState,
  runtime: TaskRuntime<null, S, R, object>,
  context: Context,
): Promise<Prepared | null | undefined> {
  if (!state.admission.pilot) {
    return undefined;
  }
  const budget = await readBudget(runtime, runtime.conversationId, context);
  if (budget.remaining === 0) {
    return undefined;
  }
  const pending = state.authPending;
  if (pending) {
    const wake = await runtime.readSignal(ProbeRetry, pending.token, context);
    if (
      pending.taskId !== runtime.taskId ||
      wake?.kind !== SignalKind.Value ||
      wake.value.token !== pending.token
    ) {
      throw new Error("Incompatible subscription authentication wake");
    }
  }
  const initialized = await initializeSubscription(state.admission.profile, runtime.signal);
  if (initialized.blocker !== undefined) {
    const blocker = initialized.blocker;
    const token = randomUUID();
    await runtime.commit(async (tx, current) => {
      const stored = await readTransactionalRun(tx, runtime.conversationId);
      if (
        stored.authPending?.token !== pending?.token ||
        (pending && current.state.checkpoint.phase !== pending.phase)
      ) {
        throw new Error("Subscription authentication checkpoint changed");
      }
      stored.authPending = {
        token,
        taskId: runtime.taskId,
        phase: current.state.checkpoint.phase,
        blocker,
      };
      stored.status = RunStatus.Waiting;
      await writeRun(tx, runtime.conversationId, stored);
      return {
        status: TaskStatus.Sleeping,
        checkpoint: current.state.checkpoint,
        signals: [ProbeRetry.key(token)],
      };
    }, context);
    return null;
  }
  if (pending) {
    await runtime.commit(async (tx, current) => {
      const stored = await readTransactionalRun(tx, runtime.conversationId);
      if (
        stored.authPending?.token !== pending.token ||
        current.state.checkpoint.phase !== pending.phase
      ) {
        throw new Error("Subscription authentication checkpoint changed");
      }
      delete stored.authPending;
      stored.status = RunStatus.Running;
      await writeRun(tx, runtime.conversationId, stored);
      return undefined;
    }, context);
    delete state.authPending;
    state.status = RunStatus.Running;
  }
  return initialized.pi;
}

/** Runs the original role wrapper after the native phase has obtained subscription authorization. */
export async function pilotBudgetedRole<S extends { phase: string }, R, T>(
  state: RunState,
  runtime: TaskRuntime<null, S, R, object>,
  context: Context,
  run: (inputs: DeliveryInputs) => Promise<T>,
  onFailure?: (tx: Tx) => Promise<void>,
) {
  const prepared = await preparePilotRole(state, runtime, context);
  if (prepared === null) {
    return { kind: RoleCompletion.Paused } as const;
  }
  return budgetedRole(
    runtime,
    context,
    async () => run(await deliveryInputs(state.admission, runtime, context, prepared)),
    onFailure,
  );
}

/** Signals only the persisted auth checkpoint on explicit resume, never an operator Repair approval. */
export async function wakePilotAuthentication(
  harness: Harness,
  state: RunState,
  decision: OperatorInput | undefined,
  context: Context,
) {
  const pending = state.authPending;
  if (
    !pending ||
    !state.admission.pilot ||
    state.pending ||
    decision !== undefined ||
    (pending.taskId !== state.workflowTask && pending.taskId !== state.repairTask)
  ) {
    throw new Error("Incompatible subscription authentication wake");
  }
  const task = await harness.getTask(pending.taskId, context);
  if (
    !task ||
    (task.state.status !== TaskStatus.Sleeping && task.state.status !== TaskStatus.Running) ||
    !task.state.checkpoint ||
    typeof task.state.checkpoint !== "object" ||
    Array.isArray(task.state.checkpoint) ||
    task.state.checkpoint.phase !== pending.phase
  ) {
    throw new Error("Missing subscription authentication task");
  }
  const delivered = await harness.signal(
    pending.taskId,
    ProbeRetry,
    pending.token,
    { token: pending.token },
    context,
  );
  if (delivered !== "delivered" && delivered !== "duplicate") {
    throw new Error("Subscription authentication wake refused");
  }
}
