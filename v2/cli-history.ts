import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { safeLabel } from "./progress-activity.js";
import { HistoryStatus, history } from "./run-history.js";
import { outside } from "./start-inputs.js";

/** Resolves an operator-owned location before touching any database or creating directories. */
function stateDirectory(project: string) {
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
