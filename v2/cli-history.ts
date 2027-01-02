import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { TaskStatus } from "./durable-contract.js";
import { describeReport } from "./durable-report.js";
import { safeLabel } from "./progress-activity.js";
import { interactiveReport } from "./progress-view.js";
import { pauseBinding } from "./run-control.js";
import { HistoryStatus, history, readStoredRun } from "./run-history.js";
import { findStart } from "./start-catalog.js";
import { outside } from "./start-inputs.js";
import { RunStatus } from "./workflow-state.js";

/** Resolves an operator-owned location before touching any database or creating directories. */
export function stateDirectory(project: string) {
  const directory = process.env.AGENTIC_SDLC_STATE_DIR ?? join(homedir(), ".agentic-sdlc", "runs");
  if (!isAbsolute(directory) || !outside(project, directory)) {
    throw new Error("Expected absolute external state directory");
  }
  let parent = resolve(directory);
  while (!existsSync(parent)) {
    if (dirname(parent) === parent) {
      throw new Error("Unavailable state directory");
    }
    parent = dirname(parent);
  }
  if (!outside(project, realpathSync(parent))) {
    throw new Error("State directory resolves inside the project");
  }
  return resolve(directory);
}

/** Displays only native history and relative report references, even if a report was edited. */
export async function showHistory(project: string, specRoot: string, change: string) {
  const stateDir = stateDirectory(project);
  const { runs, latest } = await history(stateDir, project, specRoot, change);
  if (runs.length > 0) {
    console.log("Run history | oldest first");
    for (const run of runs) {
      const label = run.status === HistoryStatus.Admitted ? run.workflowStatus : run.status;
      const marker = run.runId === latest ? " | latest" : "";
      const report =
        "reportAvailable" in run && run.reportAvailable
          ? run.report
          : `${run.runId} (report unavailable)`;
      console.log(`  ${safeLabel(label)} | ${report}${marker}`);
    }
  }
  return { stateDir, runs };
}

/** Selects admitted reports in original order, preserving a distinct action from a new task. */
export function reportItems(runs: Awaited<ReturnType<typeof history>>["runs"]) {
  return runs
    .filter((run) => run.status === HistoryStatus.Admitted)
    .map((run) => ({
      value: `Report ${run.runId}`,
      label: `Report ${run.runId}`,
      description: safeLabel(run.workflowStatus),
      runId: run.runId,
    }));
}

/** Reopens the selected native record for a safe summary, without publishing or resuming. */
export async function inspectHistory(
  target: { stateDir: string; project: string; specRoot: string; change: string },
  runId: string,
) {
  const { stateDir, project, specRoot, change } = target;
  const directory = realpathSync(stateDir);
  if (!outside(project, directory)) {
    throw new Error("State directory resolves inside the project");
  }
  const reservation = await findStart(directory, runId);
  if (
    reservation.project !== project ||
    reservation.specRoot !== specRoot ||
    reservation.change !== change
  ) {
    throw new Error("Run selection changed");
  }
  const stored = await readStoredRun(directory, reservation);
  if (stored.status !== HistoryStatus.Admitted) {
    throw new Error("Run is unavailable");
  }
  const { state, budget, evidence, task } = stored;
  const summary = describeReport(
    state,
    budget,
    evidence.blocked,
    evidence.failure,
    "acceptance" in evidence ? evidence.acceptance : undefined,
    task.state.status !== TaskStatus.Terminal,
  );
  console.log(JSON.stringify(interactiveReport(summary), null, 2));
  if (
    task.state.status === TaskStatus.Terminal ||
    state.admission.pilot ||
    summary.status !== RunStatus.Paused
  ) {
    return;
  }
  const { base, profile, model, modelDigest, endpoint, task: work } = state.admission;
  return {
    runId,
    directory,
    base,
    taskId: work.id,
    profile,
    model,
    modelDigest,
    endpoint,
    remaining: budget.remaining,
    held: budget.held,
    binding: pauseBinding(state, budget, task.state.checkpoint),
  };
}
