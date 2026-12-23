import { existsSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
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
import { readBudget } from "./inference-budget.js";
import { requirePilotSupervisor } from "./pilot-admission.js";
import { wakePilotAuthentication } from "./pilot-auth.js";
import { withProgress } from "./progress.js";
import {
  admitRun,
  bindReservedRun,
  type ReservedStart,
  requireReservation,
} from "./run-admission.js";
import { restrictSubscriptionNetwork } from "./subscription-network.js";
import {
  DecisionKind,
  OperatorDecision,
  RunStatus,
  readRun,
  WriterExecutionStatus,
} from "./workflow-state.js";

export const databaseFile = "workflow.sqlite";

/** Signals an already owned reserved run without treating a concurrent start as a new admission. */
export class RunBusyError extends Error {}

/** Owns the native writer, projects terminal results directly, and schedules pending phases through Durable. */
export function runDelivery(
  directory: string,
  start?: ReservedStart,
  decision?: string,
  closeSignal?: AbortSignal,
  subscriptionDelivery = false,
) {
  return withProgress(async (context, display) => {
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
    let idle: (() => void) | undefined;
    let harness: Harness;
    try {
      harness = await Harness.open(
        storage,
        {
          models: createModels(),
          registry,
          onWake: (wake) => {
            if (!wake.active) {
              idle?.();
            }
          },
          onReport: (message) => {
            if (!subscriptionDelivery && !display && !process.stdout.isTTY) {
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
    const requestClose = () => {
      closing ??= harness.close(context);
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
      await bindReservedRun(state.admission);
      const initialBudget = await readBudget(harness, root.id, context);
      if (initialBudget.maximumSubmissions !== state.admission.maximumSubmissions) {
        throw new Error("Invalid admitted inference budget");
      }
      process.stderr.write(`Run admitted ${state.admission.runId} PID ${process.pid}\n`);
      if (!state.workflowTask) {
        throw new Error("Missing Durable delivery task");
      }
      const originalTask = await harness.getTask(state.workflowTask, context);
      if (!originalTask) {
        throw new Error("Missing native delivery task record");
      }
      if (originalTask.state.status === TaskStatus.Terminal) {
        if (decision !== undefined) {
          throw new Error("Incompatible or stale operator decision");
        }
        const result = await terminalReport(
          harness,
          state,
          initialBudget,
          originalTask.state.outcome,
          context,
        );
        await display?.watch(harness, root.id, context);
        return result;
      }
      await display?.watch(harness, root.id, context);
      if (start && !admitted) {
        const blocked = pendingBlocker(state, initialBudget, originalTask.state.checkpoint);
        return report(state, initialBudget, blocked, undefined, undefined, true);
      }
      if (state.admission.pilot) {
        requirePilotSupervisor(state.admission.pilot);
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
        const pending = state.pending;
        const execution = state.executions.at(-1);
        const matchedGeneration =
          pending?.kind === DecisionKind.ApproveRepair
            ? state.status === RunStatus.Waiting &&
              pending.generation === (execution?.generation ?? 0) + 1
            : state.status === RunStatus.Interrupted &&
              execution?.status === WriterExecutionStatus.Interrupted &&
              pending?.generation === execution.generation;
        if (
          !pending ||
          !matchedGeneration ||
          pending.token !== decision ||
          pending.taskId !== state.repairTask ||
          pending.candidateDigest !== state.attempts[0]?.candidate.digest ||
          pending.reviewDigest !== state.finding?.digest
        ) {
          throw new Error("Incompatible or stale operator decision");
        }
        if (initialBudget.remaining === 0) {
          return report(state, initialBudget, exhaustedReason(initialBudget));
        }
        const delivered = await harness.signal(
          pending.taskId,
          OperatorDecision,
          pending.token,
          { token: decision },
          context,
        );
        if (delivered !== "delivered" && delivered !== "duplicate") {
          throw new Error(`Operator decision refused: ${delivered}`);
        }
      }
      const inactive = new Promise<void>((resolve) => {
        idle = resolve;
      });
      harness.resume();
      if (harness.wake().active) {
        await Promise.race([
          inactive,
          harness.closed.then((end) => {
            throw new Error(`Durable closed: ${end.kind}`);
          }),
        ]);
      }
      if (closing) {
        throw new Error("Run close requested");
      }
      const settled = await readRun(harness, root.id, context);
      const budget = await readBudget(harness, root.id, context);
      if (!settled.workflowTask) {
        throw new Error("Missing Durable delivery task");
      }
      const task = await harness.getTask(settled.workflowTask, context);
      if (task?.state.status === TaskStatus.Terminal) {
        return await terminalReport(harness, settled, budget, task.state.outcome, context);
      }
      if (settled.status === RunStatus.Running) {
        throw new Error("Durable stopped without a terminal result or operator decision");
      }
      const blocked =
        (settled.pending || settled.status === RunStatus.BudgetBlocked) && budget.remaining === 0
          ? exhaustedReason(budget)
          : undefined;
      return report(settled, budget, blocked);
    } catch (error) {
      if (closing) {
        await closing;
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
  });
}
