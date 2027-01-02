import { existsSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { ControlAction, controlAction } from "./control.js";
import { TaskStatus } from "./durable-contract.js";
import { DeliveryTask } from "./durable-delivery.js";
import { RepairTask } from "./durable-repair.js";
import {
  exhaustedReason,
  heldCeiling,
  pendingBlocker,
  report,
  terminalReport,
} from "./durable-report.js";
import { openRunStorage, sqliteBusy } from "./durable-storage.js";
import { durableActivity } from "./durable-wake.js";
import { readBudget, requireBudget } from "./inference-budget.js";
import { type OperatorInput, replayScopedDecision } from "./operator-response.js";
import { requireHostedAccess } from "./pi-model.js";
import { requirePilotSupervisor } from "./pilot-admission.js";
import { wakePilotAuthentication } from "./pilot-auth.js";
import { deliverDecision, requireReviewableRequest } from "./repair-decision.js";
import { requireAdmissionRisk } from "./risk.js";
import {
  admitRun,
  bindReservedRun,
  type ReservedStart,
  requireReservation,
} from "./run-admission.js";
import { pausedReport, stopOwner } from "./run-control.js";
import { deliveryTask, observeRun, runObserverKey } from "./run-observer.js";
import { restrictSubscriptionNetwork } from "./subscription-network.js";
import { requireTraversalLimits } from "./traversals.js";
import { RunStatus, readRun } from "./workflow-state.js";

export const databaseFile = "workflow.sqlite";
/** Signals an already owned reserved run without treating a concurrent start as a new admission. */
export class RunBusyError extends Error {}

/** Holds the single native writer until the current run parks, terminates or closes. */
export async function ownRun(
  directory: string,
  start: ReservedStart | undefined,
  decision: OperatorInput | undefined,
  closeSignal: AbortSignal | undefined,
  subscriptionDelivery: boolean,
  context: Context,
  inspectOnly = false,
) {
  const file = join(directory, databaseFile);
  if (!start && !existsSync(file)) {
    throw new Error("Unknown Pi run");
  }
  const storage = await openRunStorage(file).catch((error: unknown) => {
    if (start && sqliteBusy(error)) {
      throw new RunBusyError("Reserved run is active");
    }
    throw error;
  });
  const registry = createRegistry();
  registry.install(defineExtension({ name: "sdlc", tasks: [DeliveryTask, RepairTask] }));
  // Durable schedules application tasks. Its model registry contains no providers or role generation.
  const activity = durableActivity();
  let harness: Harness;
  try {
    harness = await Harness.open(
      storage,
      {
        models: createModels(),
        registry,
        onWake: activity.onWake,
        onReport: (message) => {
          if (!subscriptionDelivery && !context.value(runObserverKey)?.quietDiagnostics) {
            process.stderr.write(`Durable ${message.kind}: ${String(message.error)}\n`);
          }
        },
      },
      context,
    );
  } catch (error) {
    await storage.close(context);
    throw error;
  }
  let closing: Promise<void> | undefined;
  let restoreSubscriptionNetwork: (() => void) | undefined;
  let closeOwner = () => harness.close(context);
  const requestClose = () => {
    closing ??= closeOwner();
  };
  try {
    const root = await harness.root(context);
    const admitted = await admitRun(harness, root, start, context);
    const state = await readRun(harness, root.id, context);
    if (start) {
      requireReservation(state.admission, start.reservation);
    }
    if (
      state.admission.runId !== basename(directory) ||
      state.admission.directory !== realpathSync(directory)
    ) {
      throw new Error("Stored Pi run identity does not match the requested run");
    }
    if (Boolean(state.admission.pilot) !== subscriptionDelivery) {
      throw new Error("Explicit delivery route does not match stored admission");
    }
    const originalTask = await deliveryTask(harness, state, context);
    await bindReservedRun(state.admission);
    const initialBudget = await readBudget(harness, root.id, context);
    requireBudget(state.admission, initialBudget);
    if (!inspectOnly) {
      process.stderr.write(`Run admitted ${state.admission.runId} PID ${process.pid}\n`);
    }
    const replay = replayScopedDecision(state, decision);
    if (originalTask.state.status === TaskStatus.Terminal) {
      if (decision !== undefined && !replay) {
        throw new Error("Incompatible or stale operator decision");
      }
      const result = await terminalReport(
        harness,
        state,
        initialBudget,
        originalTask.state.outcome,
        context,
      );
      if (!inspectOnly) {
        await observeRun(harness, root.id, context);
      }
      return result;
    }
    if (inspectOnly) {
      requireReviewableRequest(state, originalTask.state.checkpoint, initialBudget.remaining);
    }
    const observing =
      inspectOnly ||
      Boolean(start && !admitted) ||
      Boolean(replay && state.pending?.token !== replay.token);
    if (!observing) {
      requireTraversalLimits(state.admission);
      requireAdmissionRisk(state.admission);
    }
    if (state.admission.pilot && !observing) {
      requirePilotSupervisor(state.admission.pilot);
    }
    closeOwner = () => stopOwner(harness, root, state, controlAction(closeSignal), context);
    if (originalTask.abortRequested && decision !== undefined) {
      throw new Error("Incompatible or stale operator decision");
    }
    if (!observing && (originalTask.abortRequested || closeSignal?.aborted)) {
      if (originalTask.abortRequested) {
        closing = stopOwner(harness, root, state, ControlAction.Cancel, context);
        await closing;
        return undefined;
      }
      requestClose();
      throw new Error("Run close requested");
    }
    if (!observing && !start) {
      await requireHostedAccess(state.admission);
    }
    const paused = originalTask.abortRequested
      ? undefined
      : await pausedReport(
          harness,
          root,
          state,
          initialBudget,
          originalTask.state.checkpoint,
          observing,
          decision,
          context,
        );
    if (paused) {
      return paused;
    }
    if (observing) {
      const blocked = pendingBlocker(state, initialBudget, originalTask.state.checkpoint);
      if (originalTask.abortRequested) {
        state.status = RunStatus.Cancelling;
      }
      return report(state, initialBudget, blocked, undefined, undefined, true);
    }
    await observeRun(harness, root.id, context);
    if (state.admission.pilot) {
      restoreSubscriptionNetwork = restrictSubscriptionNetwork();
    }
    if (heldCeiling(state, initialBudget, originalTask.state.checkpoint)) {
      return report(state, initialBudget, exhaustedReason(initialBudget));
    }
    closeSignal?.addEventListener("abort", requestClose, { once: true });
    if (closeSignal?.aborted) {
      requestClose();
      throw new Error("Run close requested");
    }
    if (state.authPending) {
      if (initialBudget.remaining === 0) {
        return report(state, initialBudget, exhaustedReason(initialBudget));
      }
      await wakePilotAuthentication(harness, state, decision, context);
    }
    if (decision !== undefined) {
      const blocked = await deliverDecision(
        root,
        state,
        decision,
        initialBudget,
        originalTask.state.checkpoint,
        context,
      );
      if (blocked) {
        return blocked;
      }
    }
    if (closing) {
      throw new Error("Run close requested");
    }
    await activity.resumeUntilParked(harness);
    if (closing) {
      throw new Error("Run close requested");
    }
    const settled = await readRun(harness, root.id, context);
    const budget = await readBudget(harness, root.id, context);
    const task = await deliveryTask(harness, settled, context);
    if (task.state.status === TaskStatus.Terminal) {
      return await terminalReport(harness, settled, budget, task.state.outcome, context);
    }
    if (settled.status === RunStatus.Running) {
      throw new Error("Durable stopped without a terminal result or operator decision");
    }
    const blocked = pendingBlocker(settled, budget, task.state.checkpoint);
    return report(settled, budget, blocked);
  } catch (error) {
    if (closing) {
      await closing;
      if (controlAction(closeSignal) !== ControlAction.Close) {
        return undefined;
      }
      throw new Error("Durable graceful close completed; resume the original run");
    }
    throw error;
  } finally {
    closeSignal?.removeEventListener("abort", requestClose);
    try {
      await (closing ?? harness.close(context));
    } finally {
      restoreSubscriptionNetwork?.();
    }
  }
}
