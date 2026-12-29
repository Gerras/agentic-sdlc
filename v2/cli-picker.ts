import { ProcessTerminal, SelectList, Text, TuiMainScreen } from "@earendil-works/pi-tui";
import { runPrompt } from "./cli-prompt.js";
import { safeLabel } from "./progress-activity.js";
import { resolveTarget } from "./start-inputs.js";
import { taskView } from "./task-view.js";

/** Displays the committed graph with native Pi navigation and no implicit selection. */
async function pick(graph: Awaited<ReturnType<typeof taskView>>) {
  const terminal = new ProcessTerminal();
  const ui = new TuiMainScreen(terminal);
  const rows = graph.tasks.map((task, index) => {
    let availability = task.eligible ? "eligible" : "blocked";
    if (task.checked) {
      availability = "checked";
    }
    const dependencies = task.dependsOn.length > 0 ? ` after ${task.dependsOn.join(", ")}` : "";
    return {
      value: task.id,
      label: `${index + 1}. ${task.id}`,
      description: `${availability}${dependencies} | ${safeLabel(task.description)}`,
    };
  });
  const eligible = new Set(graph.tasks.filter((task) => task.eligible).map((task) => task.id));
  if (eligible.size === 0) {
    throw new Error("No initially eligible tasks. Inspect dependencies with --list-tasks");
  }
  const identity = (text: string) => text;
  const headerRows = 5;
  const list = new SelectList(rows, Math.max(1, terminal.rows - headerRows), {
    selectedPrefix: identity,
    selectedText: identity,
    description: identity,
    scrollInfo: identity,
    noMatch: identity,
  });
  const selected = new Text("", 0, 0);
  const choice = Promise.withResolvers<string | undefined>();
  const cancel = () => choice.resolve(undefined);
  list.onCancel = cancel;
  list.onSelect = ({ value }) => {
    if (eligible.has(value)) {
      choice.resolve(value);
    }
  };
  list.onSelectionChange = ({ value }) => {
    selected.setText(eligible.has(value) ? `Enter starts ${value}` : `${value} is unavailable`);
  };
  list.setSelectedIndex(rows.findIndex((row) => eligible.has(row.value)));
  const initial = list.getSelectedItem();
  if (initial) {
    list.onSelectionChange(initial);
  }
  ui.addChild(
    new Text(
      `${safeLabel(graph.change)} | ${safeLabel(graph.specRoot)}\n${graph.base}\nUp/down to select | Esc to cancel`,
      0,
      0,
    ),
  );
  ui.addChild(list);
  ui.addChild(selected);
  ui.setFocus(list);
  return runPrompt(ui, choice);
}

/** Lists or selects before any delivery inputs, credentials or reservation are opened. */
export async function selectTask(request: Parameters<typeof taskView>[0], interactive: boolean) {
  if (interactive && !(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)) {
    throw new Error("--pick-task requires a terminal. Use --task <id> for unattended starts");
  }
  const graph = await taskView(request);
  if (!interactive) {
    const { base, specRoot, change, tasks } = graph;
    const view = {
      base,
      specRoot: safeLabel(specRoot),
      change: safeLabel(change),
      tasks: tasks.map((task) => ({ ...task, description: safeLabel(task.description) })),
    };
    console.log(JSON.stringify(process.stdout.isTTY ? view : graph, null, 2));
    return;
  }
  const taskId = await pick(graph);
  if (!taskId) {
    return;
  }
  const current = resolveTarget(request);
  if (current.base !== graph.base || current.project !== graph.project) {
    throw new Error("Selected revision changed. Inspect the change again");
  }
  return { taskId, base: graph.base, project: graph.project };
}
