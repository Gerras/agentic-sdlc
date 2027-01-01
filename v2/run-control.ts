import { type Context, createContextKey } from "@earendil-works/chord/context";
import type { Conversation, Harness } from "@earendil-works/pi-durable";
import { artifactDigest } from "./bindings.js";
import { ControlAction, type PauseRecord, PauseStatus } from "./control.js";
import { reconcileOwnedCheck } from "./durable-check.js";
import { TaskStatus } from "./durable-contract.js";
import { pendingBlocker, report } from "./durable-report.js";
import type { readBudget } from "./inference-budget.js";
import type { OperatorInput } from "./operator-response.js";
import { Run, type RunState, RunStatus, WriterExecutionStatus } from "./workflow-state.js";

/** Stops this owner without dispatching replacement work or changing the admitted budget. */
export async function stopOwner(
  harness: Harness,
  root: Conversation,
  state: RunState,
  action: (typeof ControlAction)[keyof typeof ControlAction],
  context: Context,
) {
  const taskId = state.workflowTask;
  if (!taskId || action === ControlAction.Close) {
    return harness.close(context);
  }
  try {
    if (action === ControlAction.Cancel) {
      await harness.abortTask(taskId, context);
      await harness.waitForTask(taskId, context);
    } else {
      await root.commit(async (tx) => {
        const task = await tx.task(taskId);
        if (!task || task.state.status === TaskStatus.Terminal || task.abortRequested) {
          return;
        }
        const doc = await tx.doc(Run, root.id);
        doc.control = { runId: state.admission.runId, taskId, status: PauseStatus.Requested };
      }, context);
    }
  } finally {
    await harness.close(context);
  }
}

export const selectedPauseKey = createContextKey<string>("sdlc.selected-pause");

/** Binds an open picker to the original native task, admission, budget and waiting work. */
export function pauseBinding(
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  checkpoint: unknown,
) {
  const { admission, workflowTask, pending } = state;
  return artifactDigest({ admission, workflowTask, pending, budget, checkpoint });
}

/** Confirms a pause only on a newly opened owner, before any wake, authentication or decision. */
export async function pausedReport(
  harness: Harness,
  root: Conversation,
  state: RunState,
  budget: Awaited<ReturnType<typeof readBudget>>,
  checkpoint: unknown,
  inspectOnly: boolean,
  decision: OperatorInput | undefined,
  context: Context,
) {
  const control = (await harness.snapshot(Run, root.id, context))?.control;
  const selected = context.value(selectedPauseKey);
  if (
    !inspectOnly &&
    selected &&
    (control?.status !== PauseStatus.Paused || selected !== pauseBinding(state, budget, checkpoint))
  ) {
    throw new Error("The selected pause changed");
  }
  if (!control) {
    return undefined;
  }
  requirePauseIdentity(control, state);
  if (decision !== undefined) {
    throw new Error("Resume the paused run before delivering an operator decision");
  }
  const confirm = control.status === PauseStatus.Requested;
  if (confirm || !inspectOnly) {
    await root.commit(async (tx) => {
      const doc = await tx.doc(Run, root.id);
      doc.control = confirm ? { ...control, status: PauseStatus.Paused } : null;
    }, context);
  }
  if (!confirm && !inspectOnly && !state.pending && !state.authPending) {
    return undefined;
  }
  const blocked = pendingBlocker(state, budget, checkpoint);
  if (!confirm && !inspectOnly) {
    // A plain resume can lift the pause but cannot grant another decision or reauthenticate.
    return report(state, budget, blocked);
  }
  return report(
    { ...state, status: RunStatus.Paused },
    budget,
    blocked,
    undefined,
    undefined,
    !blocked,
  );
}

/** Binds a retained pause to this exact delivery task before reporting or lifting it. */
export function requirePauseIdentity(control: PauseRecord, state: RunState) {
  if (
    control.runId !== state.admission.runId ||
    control.taskId !== state.workflowTask ||
    !Object.values(PauseStatus).includes(control.status)
  ) {
    throw new Error("Invalid paused run identity");
  }
}

/** Drains the exact owned check and fences outstanding writers after native abort has joined them. */
export function cancelledState(state: RunState) {
  if (state.activeCheck) {
    reconcileOwnedCheck(state.admission, state.activeCheck);
    state.cancelledCheck = state.activeCheck;
    delete state.activeCheck;
  }
  for (const writer of [state.implementations.at(-1), state.executions.at(-1)]) {
    if (writer?.status === WriterExecutionStatus.Running) {
      writer.status = WriterExecutionStatus.Interrupted;
    }
  }
  delete state.pending;
  delete state.authPending;
  state.status = RunStatus.Cancelled;
  state.reason = "Cancelled by the local operator. Remaining work requires developer review.";
}
