import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { TaskOutcomeStatus, TaskOwner, TaskStatus } from "./durable-contract.js";
import { DeliveryTask } from "./durable-delivery.js";
import { RepairTask } from "./durable-repair.js";
import { openRunStorage } from "./durable-storage.js";
import {
  type Admission,
  DecisionKind,
  OperatorDecision,
  RepairExecutionStatus,
  Run,
  type RunState,
  RunStatus,
  readRun,
  writeRun,
} from "./workflow-state.js";

export const databaseFile = "workflow.sqlite";

/** Derives the portable report from the authoritative Durable document. */
function report(state: RunState) {
  if (!state.plan) {
    throw new Error("Delivery has no accepted Plan");
  }
  const { admission } = state;
  const reportPath = join(admission.directory, "report.json");
  const output = {
    runId: admission.runId,
    requestKey: admission.requestKey,
    change: admission.change,
    task: admission.task.id,
    base: admission.base,
    requirementsDigest: admission.requirementsDigest,
    status: state.status,
    plan: state.plan,
    attempts: state.attempts,
    repairs: state.repairs,
    workflowTask: state.workflowTask,
    repairTask: state.repairTask,
    executions: state.executions,
    decisions: state.decisions,
    pending: state.pending,
    reason: state.reason,
    patchPath: state.attempts.at(-1)?.patchPath,
    reportPath,
  };
  writeFileSync(reportPath, JSON.stringify(output, null, 2));
  return output;
}

/** Owns one native writer for the CLI invocation and lets Durable schedule until no phase can run. */
export async function runDelivery(directory: string, admission?: Admission, decision?: string) {
  const file = join(directory, databaseFile);
  if (!admission && !existsSync(file)) {
    throw new Error("Unknown Pi run");
  }
  const storage = await openRunStorage(file);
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
        onReport: (message) =>
          process.stderr.write(`Durable ${message.kind}: ${String(message.error)}\n`),
      },
      context,
    );
  } catch (error) {
    await storage.close(context);
    throw error;
  }
  try {
    const root = await harness.root(context);
    if (admission) {
      await root.commit(async (tx) => {
        const doc = await tx.doc(Run, root.id);
        if (doc.state !== null) {
          throw new Error("Run already admitted");
        }
        const workflowTask = await tx.createTask(DeliveryTask, null, {
          ownership: { kind: TaskOwner.Conversation },
        });
        await writeRun(tx, root.id, {
          admission,
          workflowTask,
          status: RunStatus.Running,
          attempts: [],
          repairs: 0,
          executions: [],
          decisions: [],
        });
      }, context);
    }
    const state = await readRun(harness, root.id, context);
    if (
      state.admission.runId !== basename(directory) ||
      state.admission.directory !== realpathSync(directory)
    ) {
      throw new Error("Stored Pi run identity does not match the requested run");
    }
    if (decision !== undefined) {
      const pending = state.pending;
      const execution = state.executions.at(-1);
      const matchedGeneration =
        pending?.kind === DecisionKind.ApproveRepair
          ? state.status === RunStatus.Waiting &&
            pending.generation === (execution?.generation ?? 0) + 1
          : state.status === RunStatus.Interrupted &&
            execution?.status === RepairExecutionStatus.Interrupted &&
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
    const settled = await readRun(harness, root.id, context);
    if (!settled.workflowTask) {
      throw new Error("Missing Durable delivery task");
    }
    const task = await harness.getTask(settled.workflowTask, context);
    if (
      task?.state.status === TaskStatus.Terminal &&
      task.state.outcome.status !== TaskOutcomeStatus.Completed
    ) {
      throw new Error(`Delivery task ended: ${JSON.stringify(task.state.outcome)}`);
    }
    if (settled.status === RunStatus.Running) {
      throw new Error("Durable stopped without a terminal result or operator decision");
    }
    return report(settled);
  } finally {
    await harness.close(context);
  }
}
