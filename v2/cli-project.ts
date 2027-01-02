import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type Context, withContextValue } from "@earendil-works/chord/context";
import { artifactDigest } from "./bindings.js";
import type { browse } from "./cli-changes.js";
import { cliControls } from "./cli-controls.js";
import { inspectHistory, reportItems } from "./cli-history.js";
import { pickRow, taskItems } from "./cli-picker.js";
import { deliveryCommand, terminalDiagnostic } from "./cli-report.js";
import { hostedApi } from "./hosted-provider.js";
import { inferenceEndpoint } from "./inference-transport.js";
import { safeLabel } from "./progress-activity.js";
import { resolvePiModel } from "./roles.js";
import { selectedPauseKey } from "./run-control.js";
import { resume, start } from "./start.js";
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
  if (selected.api === hostedApi) {
    throw new Error(profileHint);
  }
  return {
    profile,
    model,
    expectedModelDigest: artifactDigest(selected),
    endpoint: inferenceEndpoint(selected.baseUrl),
  };
}

const Choice = { Cancel: "Cancel", Start: "Start", Resume: "Resume" } as const;

/** Defaults to cancellation so inspecting a task or pressing Enter twice cannot spend a request. */
async function confirmDelivery(title: string, action: typeof Choice.Start | typeof Choice.Resume) {
  const values = [Choice.Cancel, action];
  const rows = values.map((value) => ({ value, label: value }));
  return (await pickRow(title, rows, new Set(values), "chooses")) === action;
}

/** Lists previous runs even when the operator has no local model for new starts. */
async function chooseAction(selection: Selection, configured: boolean) {
  const { tasks } = selection;
  const eligible = new Set(tasks.filter((task) => task.eligible).map((task) => task.id));
  const reports = reportItems(selection.runs);
  if (eligible.size === 0) {
    console.log("No eligible tasks in this commit.");
  } else if (!configured) {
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
  const paused = report ? await inspectHistory(selection, report.runId) : undefined;
  if (report) {
    return paused ? { paused } : undefined;
  }
  return { taskId: choice };
}

/** The inspected native pause, carried only while the run owner is closed. */
type Paused = NonNullable<Awaited<ReturnType<typeof inspectHistory>>>;
const profileHint = "Check the external Pi profile and local loopback model.";

/** Authorizes only the inspected pause and original model, with no implicit gate response. */
async function resumeSelected(
  paused: Paused,
  project: string,
  directory: string,
  route: Awaited<ReturnType<typeof localRoute>>,
) {
  const { model } = route;
  if (
    paused.profile !== route.profile ||
    paused.model !== model ||
    paused.endpoint !== route.endpoint ||
    (paused.modelDigest && paused.modelDigest !== route.expectedModelDigest)
  ) {
    throw new Error(profileHint);
  }
  const title = `Resume paused run ${paused.runId} | ${safeLabel(paused.taskId)}\n${safeLabel(paused.base)}\n${safeLabel(model)} | ${paused.remaining} submissions left | ${paused.held} held`;
  if (!(await confirmDelivery(title, Choice.Resume))) {
    return;
  }
  const current = await localRoute(project, directory, model);
  if (
    current.profile !== route.profile ||
    current.expectedModelDigest !== route.expectedModelDigest
  ) {
    throw new Error(profileHint);
  }
  await controlledDelivery((context, signal) =>
    resume(
      paused.directory,
      paused.runId,
      undefined,
      signal,
      false,
      withContextValue(selectedPauseKey, paused.binding, context),
    ),
  );
}

/** Restores native controls on setup failure, success or operator interruption. */
async function controlledDelivery(
  action: (context: Context, signal: AbortSignal) => ReturnType<typeof start>,
) {
  const controls = cliControls(true, false);
  try {
    await deliveryCommand((context) => action(context, controls.signal), false, controls.dispose);
  } finally {
    controls.dispose();
  }
}

/** Hands confirmed work to the existing start or resume owner with the normal progress view. */
export async function selectDelivery(selection: Selection) {
  const { project, base, specRoot, change, stateDir } = selection;
  const { AGENTIC_SDLC_PI_PROFILE: directory, AGENTIC_SDLC_PI_MODEL: model } = process.env;
  let hint = "Unable to inspect this selection. Reopen the change and try again.";
  try {
    const selected = await chooseAction(selection, Boolean(directory && model));
    if (!selected || !directory || !model) {
      return;
    }
    hint = profileHint;
    const route = await localRoute(project, directory, model);
    if ("paused" in selected) {
      hint = "";
      return await resumeSelected(selected.paused, project, directory, route);
    }
    const { taskId } = selected;
    const title = `Confirm local delivery | ${safeLabel(change)} | ${safeLabel(taskId)}\n${base}\n${safeLabel(model)} | up to ${defaultSubmissionLimit} submissions | isolated checkout`;
    if (!(await confirmDelivery(title, Choice.Start))) {
      return;
    }
    hint = "Selected revision changed. Inspect the change again";
    const current = resolveTarget({ project, specRoot, revision: "HEAD" });
    if (current.base !== base || current.project !== project) {
      throw new Error(hint);
    }
    hint = profileHint;
    if (localProfile(project, directory) !== route.profile) {
      throw new Error(hint);
    }
    hint = "";
    const request = {
      project,
      specRoot,
      change,
      taskId,
      revision: base,
      stateDir,
      requestKey: randomUUID(),
      model,
      profile: route.profile,
      expectedModelDigest: route.expectedModelDigest,
    };
    await controlledDelivery((context, closeSignal) => start({ ...request, closeSignal }, context));
  } catch (error) {
    console.error(hint || terminalDiagnostic(error));
    process.exitCode = 1;
  }
}
