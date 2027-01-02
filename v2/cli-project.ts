import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { artifactDigest } from "./bindings.js";
import type { browse } from "./cli-changes.js";
import { cliControls } from "./cli-controls.js";
import { inspectHistory, reportItems } from "./cli-history.js";
import { pickRow, taskItems } from "./cli-picker.js";
import { deliveryCommand, terminalDiagnostic } from "./cli-report.js";
import { safeLabel } from "./progress-activity.js";
import { resolvePiModel } from "./roles.js";
import { start } from "./start.js";
import { defaultSubmissionLimit, outside, resolveTarget } from "./start-inputs.js";

/** A committed selection with its task rows and external history, after scratch cleanup. */
type Selection = NonNullable<Awaited<ReturnType<typeof browse>>>;

/** Refuses a project-supplied profile, including file replacements during confirmation. */
function localProfile(project: string, directory: string) {
  const profile = realpathSync(directory);
  if (!isAbsolute(directory) || !outside(project, profile)) {
    throw new Error("Expected an external profile");
  }
  for (const name of ["models.json", "auth.json"]) {
    const file = lstatSync(join(profile, name), { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) {
      throw new Error("Expected ordinary profile files");
    }
  }
  return profile;
}

/** Resolves the displayed route through Pi's offline model catalog. */
async function localRoute(project: string, directory: string, model: string) {
  const profile = localProfile(project, directory);
  const selected = await resolvePiModel(profile, model);
  return { profile, model, expectedModelDigest: artifactDigest(selected) };
}

const Choice = { Cancel: "Cancel", Start: "Start" } as const;

/** Defaults to cancellation so inspecting a task or pressing Enter twice cannot spend a request. */
async function confirmDelivery(title: string) {
  const values = Object.values(Choice);
  const rows = values.map((value) => ({ value, label: value }));
  return (await pickRow(title, rows, new Set(values), "chooses")) === Choice.Start;
}

/** Hands a confirmed selection to the same owner, controls and progress as an explicit start. */
export async function selectDelivery(selection: Selection) {
  const { tasks, project, base, specRoot, change, stateDir } = selection;
  const eligible = new Set(tasks.filter((task) => task.eligible).map((task) => task.id));
  const reports = reportItems(selection.runs);
  const { AGENTIC_SDLC_PI_PROFILE: directory, AGENTIC_SDLC_PI_MODEL: model } = process.env;
  if (eligible.size === 0) {
    console.log("No eligible tasks in this commit.");
  } else if (!directory || !model) {
    console.log(
      "No run started. Configure AGENTIC_SDLC_PI_PROFILE and AGENTIC_SDLC_PI_MODEL for local delivery.",
    );
    eligible.clear();
  }
  const rows = eligible.size > 0 ? taskItems(tasks) : [];
  for (const report of reports) {
    eligible.add(report.value);
  }
  if (eligible.size === 0) {
    return;
  }

  let hint = "Unable to inspect this selection. Reopen the change and try again.";
  try {
    const choice = await pickRow(
      "Select a new task or inspect a report",
      [...rows, ...reports],
      eligible,
      "reviews",
    );
    if (!choice) {
      return;
    }
    const report = reports.find((row) => row.value === choice);
    if (report) {
      return await inspectHistory(selection, report.runId);
    }
    if (!directory || !model) {
      return;
    }
    const taskId = choice;
    hint = "Check the external Pi profile and local loopback model.";
    const route = await localRoute(project, directory, model);
    hint = "Unable to confirm the selected task.";
    const title = `Confirm local delivery | ${safeLabel(change)} | ${safeLabel(taskId)}\n${base}\n${safeLabel(model)} | up to ${defaultSubmissionLimit} submissions | isolated checkout`;
    if (!(await confirmDelivery(title))) {
      return;
    }
    hint = "Selected revision changed. Inspect the change again";
    const current = resolveTarget({ project, specRoot, revision: "HEAD" });
    if (current.base !== base || current.project !== project) {
      throw new Error(hint);
    }
    hint = "Check the external Pi profile and local loopback model.";
    if (localProfile(project, directory) !== route.profile) {
      throw new Error(hint);
    }
    hint = "";
    const controls = cliControls(true, false);
    try {
      const request = {
        project,
        specRoot,
        change,
        taskId,
        revision: base,
        stateDir,
        requestKey: randomUUID(),
        ...route,
        closeSignal: controls.signal,
      };
      await deliveryCommand((context) => start(request, context), false, controls.dispose);
    } finally {
      controls.dispose();
    }
  } catch (error) {
    console.error(hint || terminalDiagnostic(error));
    process.exitCode = 1;
  }
}
