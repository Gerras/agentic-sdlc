import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, type Context, withContextValue } from "@earendil-works/chord/context";
import {
  Input,
  ProcessTerminal,
  Text,
  TuiMainScreen,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { chatGPTHint } from "./chatgpt.js";
import { chooseDraft, showProbe } from "./cli-draft.js";
import { stateDirectory } from "./cli-history.js";
import { pickRow } from "./cli-picker.js";
import { runPrompt } from "./cli-prompt.js";
import { authorizeModel, displayedRoute } from "./cli-provider.js";
import { currentProject } from "./cli-root.js";
import { hostedChoice, hostedHint } from "./hosted-provider.js";
import { shellProgress } from "./progress.js";
import { safeLabel, safeLine } from "./progress-activity.js";
import { ResponseKind, requestText } from "./request-draft.js";
import { planningSubmissionLimit, revisitRequest, startRequest } from "./request-start.js";
import { roleActivityKey } from "./role-activity.js";

export const describeChange = "Describe a new change";
const Choice = {
  Setup: "Set up privately",
  Cancel: "Cancel",
  Answer: "Answer",
  Revise: "Revise",
} as const;

/** The picker can supply a prompt or reopen a known request without changing stored authority. */
type Selection = { request?: string; key?: string; limit?: number; id?: string };

/** Uses the native Pi editor. Dismissing an input sends no answer. */
async function ask(label: string) {
  const ui = new TuiMainScreen(new ProcessTerminal());
  const pending = Promise.withResolvers<string | undefined>();
  const editor = new Input();
  editor.onSubmit = (value) => pending.resolve(value);
  editor.onEscape = () => pending.resolve(undefined);
  ui.addChild(new Text(`${label} | Enter to continue | Esc to close`, 0, 0));
  ui.addChild(editor);
  ui.setFocus(editor);
  return runPrompt(ui, pending, true);
}

/** Keeps the non-spending action selected whenever the terminal asks to proceed. */
async function choose(title: string, leave: string, action: string) {
  const values = [leave, action];
  return (
    (await pickRow(
      title,
      values.map((value) => ({ value, label: value })),
      new Set(values),
      "chooses",
    )) === action
  );
}

const defaultColumns = 80;

/** Wraps the complete schema-bounded question or draft field at the current terminal width. */
function showLine(prefix: string, value: string) {
  const line = prefix + safeLine(value);
  console.log(wrapTextWithAnsi(line, process.stdout.columns || defaultColumns).join("\n"));
}

/** Presents a saved or fresh turn without shortening the text needed to answer or revise it. */
function present(result: Awaited<ReturnType<typeof startRequest>>) {
  const { turn, base, model, budget, runId } = result;
  console.log(
    `Request ${runId} | ${base}\n${safeLabel(model)} | ${budget.remaining} submissions left | ${budget.held} held`,
  );
  console.log(`Reopen with agentic-sdlc start --continue-request ${runId}`);
  if (!turn || (!result.ready && !turn.approval)) {
    console.error("Planning stopped. Check the original model, inputs and remaining budget.");
    process.exitCode = 1;
    return;
  }
  const response = turn.response;
  if (response.kind === ResponseKind.Question) {
    showLine("Pi asks | ", response.question);
  } else {
    showLine("Plan | ", response.summary);
    for (const step of response.steps) {
      showLine("- ", step);
    }
    for (const [name, value] of Object.entries({
      Evidence: response.evidence,
      Scope: response.files,
      Assumption: [response.assumptions],
      Risk: [response.risk],
      When: [response.when],
      Expected: [response.expected],
      Regression: [response.regression],
    })) {
      for (const line of value) {
        showLine(`${name} | `, line);
      }
    }
    showProbe(response);
    if ("path" in turn) {
      console.log(`Full draft in private state | ${turn.path}`);
      console.log(
        turn.approval
          ? "Implementation authorized. Check the linked delivery."
          : "Proposed check only. Implementation has not started.",
      );
    }
  }
  if (budget.remaining > 0) {
    return response.kind === ResponseKind.Question ? Choice.Answer : Choice.Revise;
  }
}

/** Releases the native owner before each question and checks the original route on every answer or approval. */
async function review(
  project: string,
  stateDir: string,
  initial: Awaited<ReturnType<typeof startRequest>>,
  context: Context,
) {
  let result = initial;
  while (true) {
    const action = present(result);
    const { model, runId, turn } = result;
    if (currentProject().base !== result.base) {
      console.log(
        "This request is for a different commit. Start a new request to plan against HEAD.",
      );
      return;
    }
    if (!action || !turn) {
      return;
    }
    const hosted = Boolean(hostedChoice(model));
    if (!(await chooseDraft(project, stateDir, result, action, hosted))) {
      return;
    }
    const text = await ask(action === Choice.Answer ? "Your example" : "What should Pi revise?");
    if (!text) {
      return;
    }
    const route = await displayedRoute(project, result.profile, model, hosted);
    if (currentProject().base !== result.base) {
      throw new Error("Revision changed");
    }
    result = await revisitRequest(
      project,
      stateDir,
      runId,
      {
        token: turn.token,
        feedback: text,
        model,
        profile: route.profile,
        modelDigest: route.expectedModelDigest,
      },
      context,
    );
  }
}

/** Plans against HEAD with a confirmed model. A separate explicit decision can authorize an isolated edit. */
export async function describe(
  target: ReturnType<typeof currentProject>,
  selection: Selection = {},
) {
  const { project, base, specRoot } = target;
  const display = shellProgress(process.stderr);
  const context = withContextValue(roleActivityKey, display.activity, BACKGROUND_CONTEXT);
  let hint = "Check the saved request, repository and external state directory.";
  try {
    const stateDir = stateDirectory(project);
    if (selection.id !== undefined) {
      return await review(
        project,
        stateDir,
        await revisitRequest(project, stateDir, selection.id),
        context,
      );
    }
    const description = selection.request ?? (await ask("What should change?"));
    if (!description) {
      return;
    }
    hint = "Describe one change in a single line without private data.";
    const request = requestText(description);
    if (
      !specRoot &&
      !(await choose(
        "No OpenSpec root. Draft OpenSpec files in private state without editing this checkout?",
        Choice.Cancel,
        Choice.Setup,
      ))
    ) {
      return;
    }
    const maximumSubmissions = selection.limit ?? planningSubmissionLimit;
    hint = "Check the configured Pi model and provider access.";
    const route = await authorizeModel(
      project,
      `read-only planning | ${base}\nPi can send your request and committed project source to the selected model.`,
      maximumSubmissions,
      "Plan",
    );
    if (!route) {
      return;
    }
    hint = "The selected revision changed. Inspect the project again.";
    if (currentProject().base !== base) {
      throw new Error(hint);
    }
    hint = "Check the planning request, selected provider and original budget.";
    const result = await startRequest(
      {
        project,
        stateDir,
        revision: base,
        specRoot: specRoot ?? "openspec",
        maximumSubmissions,
        requestKey: selection.key ?? randomUUID(),
        request,
        ...route,
      },
      context,
    );
    await review(project, stateDir, result, context);
  } catch (error) {
    console.error(
      error instanceof Error && [hostedHint, chatGPTHint].includes(error.message)
        ? hostedHint
        : hint,
    );
    process.exitCode = 1;
  } finally {
    await display.close();
  }
}
