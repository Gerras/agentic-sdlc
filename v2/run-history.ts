import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { PauseStatus } from "./control.js";
import { TaskStatus } from "./durable-contract.js";
import { databaseFile } from "./durable-host.js";
import { pendingBlocker, reportStatus, terminalEvidence } from "./durable-report.js";
import { openRunStorage, sqliteBusy } from "./durable-storage.js";
import { readBudget } from "./inference-budget.js";
import { requireReservation } from "./run-admission.js";
import { requirePauseIdentity } from "./run-control.js";
import { type StartReservation, startHistory } from "./start-catalog.js";
import { outside } from "./start-inputs.js";
import { Run, RunStatus, stateOf } from "./workflow-state.js";

export const HistoryStatus = {
  Reserved: "reserved",
  Busy: "busy",
  Admitted: "admitted",
  Missing: "missing",
} as const;

/** Reads a reserved store under its native owner without dispatch, signaling or publication. */
export async function readStoredRun(directory: string, reservation: StartReservation) {
  const common = { runId: reservation.runId, order: reservation.order };
  const runDir = join(directory, reservation.runId);
  const file = join(runDir, databaseFile);
  if (!existsSync(file)) {
    if (reservation.storeIdentity) {
      return {
        ...common,
        status: HistoryStatus.Missing,
        report: `${reservation.runId}/report.json`,
        reportAvailable: false,
      };
    }
    return { ...common, status: HistoryStatus.Reserved };
  }
  if (realpathSync(runDir) !== runDir) {
    throw new Error("Reserved run directory is not canonical");
  }
  // Pi's SQLite schema initialization writes even in database read-only mode.
  // Acquire the existing native exclusive connection briefly; a busy owner stays in control.
  const storage = await openRunStorage(file).catch((error: unknown) => {
    if (sqliteBusy(error)) {
      return undefined;
    }
    throw error;
  });
  if (!storage) {
    return {
      ...common,
      status: HistoryStatus.Busy,
      ...(reservation.storeIdentity ? { report: `${reservation.runId}/report.json` } : {}),
    };
  }
  let harness: Harness;
  try {
    harness = await Harness.open(
      storage,
      {
        models: createModels(),
        registry: createRegistry(),
        readOnly: true,
      },
      context,
    );
  } catch (error) {
    await storage.close(context);
    throw error;
  }
  try {
    const roots = await storage.scanConversations({}, 1, undefined, context);
    if (roots.items.length === 0) {
      if (reservation.storeIdentity) {
        throw new Error("Reserved run store identity changed");
      }
      return { ...common, status: HistoryStatus.Reserved };
    }
    const root = await harness.root(context);
    const doc = await harness.snapshot(Run, root.id, context);
    if (!doc?.state) {
      if (reservation.storeIdentity) {
        throw new Error("Reserved run store identity changed");
      }
      return { ...common, status: HistoryStatus.Reserved };
    }
    const state = stateOf(doc.state);
    requireReservation(state.admission, reservation);
    if (!state.workflowTask || state.admission.directory !== runDir) {
      throw new Error("Stored run does not match reserved start");
    }
    const task = await harness.getTask(state.workflowTask, context);
    if (!task) {
      throw new Error("Missing native delivery task record");
    }
    const budget = await readBudget(harness, root.id, context);
    if (budget.maximumSubmissions !== state.admission.maximumSubmissions) {
      throw new Error("Invalid admitted inference budget");
    }
    const evidence =
      task.state.status === TaskStatus.Terminal
        ? await terminalEvidence(harness, state, budget, task.state.outcome, context)
        : { blocked: pendingBlocker(state, budget, task.state.checkpoint), failure: undefined };
    if (task.state.status !== TaskStatus.Terminal) {
      if (task.abortRequested) {
        state.status = RunStatus.Cancelling;
      } else if (doc.control) {
        requirePauseIdentity(doc.control, state);
        state.status =
          doc.control.status === PauseStatus.Requested ? RunStatus.Pausing : RunStatus.Paused;
      }
    }
    return { ...common, status: HistoryStatus.Admitted, state, task, budget, evidence };
  } finally {
    await harness.close(context);
  }
}

/** Projects only the public history fields, never the private native document or role receipts. */
async function historyItem(directory: string, reservation: StartReservation) {
  const stored = await readStoredRun(directory, reservation);
  if (stored.status !== HistoryStatus.Admitted) {
    return stored;
  }
  const { runId, order, state, task, budget, evidence } = stored;
  const report = lstatSync(join(directory, runId, "report.json"), { throwIfNoEntry: false });
  return {
    runId,
    order,
    status: HistoryStatus.Admitted,
    workflowStatus: reportStatus(state, evidence.blocked, evidence.failure),
    taskStatus: task.state.status,
    resumeRequired: task.state.status !== TaskStatus.Terminal,
    budget: {
      maximumSubmissions: budget.maximumSubmissions,
      held: budget.held,
      settled: budget.settled,
      remaining: budget.remaining,
    },
    ...(evidence.blocked ? { budgetBlocker: evidence.blocked } : {}),
    ...(task.state.status === TaskStatus.Terminal ? { outcome: task.state.outcome.status } : {}),
    report: `${reservation.runId}/report.json`,
    reportAvailable: Boolean(report?.isFile() && report.nlink === 1),
  };
}

/** Lists runs for an explicit selected change in committed start order, without running them. */
export async function history(stateDir: string, project: string, specRoot: string, change: string) {
  const directory = existsSync(stateDir) ? realpathSync(stateDir) : resolve(stateDir);
  const canonicalProject = realpathSync(project);
  if (!outside(canonicalProject, directory)) {
    throw new Error("The run directory must be outside the project");
  }
  const selectedRoot = relative(canonicalProject, resolve(canonicalProject, specRoot)).replaceAll(
    "\\",
    "/",
  );
  const reserved = await startHistory(directory, canonicalProject, selectedRoot, change);
  const runs = [];
  for (const entry of reserved) {
    runs.push(await historyItem(directory, entry));
  }
  const latest = runs.at(-1);
  return {
    change,
    latest: reserved.at(-1)?.runId ?? null,
    latestReport: latest && "report" in latest ? (latest.report ?? null) : null,
    runs,
  };
}
