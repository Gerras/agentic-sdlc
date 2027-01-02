import { randomUUID } from "node:crypto";
import { type Context, withContextValue } from "@earendil-works/chord/context";
import type { browse } from "./cli-changes.js";
import { cliControls } from "./cli-controls.js";
import { inspectHistory, reportItems } from "./cli-history.js";
import { pickRow, taskItems } from "./cli-picker.js";
import { authorizeModel, displayedRoute, profileHint } from "./cli-provider.js";
import { deliveryCommand, terminalDiagnostic } from "./cli-report.js";
import { chatGPTSelection, hostedChoice, hostedProfile } from "./hosted-provider.js";
import { safeLabel } from "./progress-activity.js";
import { selectedPauseKey } from "./run-control.js";
import { resume, start } from "./start.js";
import { defaultSubmissionLimit, resolveTarget } from "./start-inputs.js";

/** A committed selection with its task rows and external history, after scratch cleanup. */
type Selection = NonNullable<Awaited<ReturnType<typeof browse>>>;

const Choice = { Cancel: "Cancel", Resume: "Resume" } as const;

/** Defaults to cancellation so inspecting a task or pressing Enter twice cannot spend a request. */
async function confirmDelivery(title: string, action: typeof Choice.Resume) {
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
    configured ? [...rows, ...reports] : [...reports, ...rows],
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

/** Authorizes only the inspected pause and original model, with no implicit gate response. */
async function resumeSelected(
  paused: Paused,
  project: string,
  directory: string,
  route: Awaited<ReturnType<typeof displayedRoute>>,
) {
  const { model } = route;
  const hosted = Boolean(hostedChoice(model));
  if (
    paused.profile !== route.profile ||
    paused.model !== model ||
    paused.endpoint !== route.endpoint ||
    (paused.modelDigest && paused.modelDigest !== route.expectedModelDigest)
  ) {
    throw new Error(profileHint);
  }
  const billing = chatGPTSelection(model) ? "ChatGPT plan" : "API key, paid usage";
  const title = `Resume paused run ${paused.runId} | ${safeLabel(paused.taskId)}\n${safeLabel(paused.base)}\n${safeLabel(model)} | ${hosted ? billing : "loopback"} | ${paused.remaining} submissions left | ${paused.held} held`;
  if (!(await confirmDelivery(title, Choice.Resume))) {
    return;
  }
  const current = await displayedRoute(project, directory, model, hosted);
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
export async function controlledDelivery(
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
    if (!selected) {
      return;
    }
    hint = "";
    if ("paused" in selected) {
      const { paused } = selected;
      const hosted = Boolean(hostedChoice(paused.model));
      const original = hosted ? hostedProfile() : directory;
      const pinned = hosted ? paused.model : model;
      if (!original || !pinned) {
        return;
      }
      const route = await displayedRoute(project, original, pinned, hosted);
      return await resumeSelected(paused, project, original, route);
    }
    const { taskId } = selected;
    const title = `delivery | ${safeLabel(change)} | ${safeLabel(taskId)}\n${base}`;
    const route = await authorizeModel(project, title, defaultSubmissionLimit);
    if (!route) {
      return;
    }
    hint = "Selected revision changed. Inspect the change again";
    const current = resolveTarget({ project, specRoot, revision: "HEAD" });
    if (current.base !== base || current.project !== project) {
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
      model: route.model,
      profile: route.profile,
      expectedModelDigest: route.expectedModelDigest,
    };
    await controlledDelivery((context, closeSignal) => start({ ...request, closeSignal }, context));
  } catch (error) {
    console.error(hint || terminalDiagnostic(error));
    process.exitCode = 1;
  }
}
