import { mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { IntakeStatus } from "../src/controller/intake/intake-status.js";
import { listChanges } from "../src/controller/intake/openspec.js";
import { startIntake } from "../src/controller/intake/start.js";
import { checkout } from "./candidate.js";
import { showHistory } from "./cli-history.js";
import { describe, describeChange } from "./cli-new-request.js";
import { pickRow, taskItems } from "./cli-picker.js";
import { currentProject } from "./cli-root.js";
import { safeLabel } from "./progress-activity.js";
import { outside } from "./start-inputs.js";
import { taskRows } from "./task-view.js";

const shortCommitLength = 12;

/** Inspects only HEAD, without loading a model, reserving a run or using local edits. */
export async function browse() {
  let hint =
    "Use a Git repository with a committed revision and select one of the configured projects.";
  try {
    const target = currentProject();
    const { project, base, specRoot } = target;
    const interactive = process.stdout.isTTY && process.stderr.isTTY && process.stdin.isTTY;
    if (!specRoot && interactive) {
      const item = { value: describeChange, label: describeChange };
      if (await pickRow(safeLabel(basename(project)), [item], new Set([item.value]), "chooses")) {
        await describe(target);
      }
      return;
    }
    if (!specRoot) {
      throw new Error(hint);
    }
    hint =
      "Cannot inspect this commit. Check the local OpenSpec root and use a temporary directory outside the repository.";
    const temporary = realpathSync(tmpdir());
    if (!outside(project, temporary)) {
      throw new Error(hint);
    }
    using scratch = mkdtempDisposableSync(join(temporary, "pi-changes-"));
    const root = join(scratch.path, "source");
    checkout(project, root, base);
    const changes = await listChanges(join(root, specRoot));
    const repository = basename(project);
    if (!process.stdout.isTTY) {
      console.log(JSON.stringify({ repository, base, specRoot, changes }, null, 2));
      return;
    }
    const title = `${safeLabel(repository)} | ${safeLabel(specRoot)} | ${base.slice(0, shortCommitLength)} | read-only`;
    if (changes.length === 0 && !interactive) {
      console.log(`${title}\nNo active OpenSpec changes in HEAD.`);
      return;
    }
    const rows = changes.map(({ name, completedTasks, totalTasks }) => ({
      value: name,
      label: safeLabel(name),
      description: `${completedTasks}/${totalTasks} tasks complete`,
    }));
    if (!process.stdin.isTTY || !process.stderr.isTTY) {
      console.log(title);
      for (const row of rows) {
        console.log(row.label, row.description);
      }
      return;
    }
    rows.push({ value: describeChange, label: describeChange, description: "Read-only planning" });
    const choices = new Set(rows.map((row) => row.value));
    const change = await pickRow(title, rows, choices, "inspects");
    if (change === describeChange) {
      await describe(target);
      return;
    }
    if (!change) {
      return;
    }
    console.log(`${title}\n${safeLabel(change)}`);
    hint = "Cannot read run history. Check AGENTIC_SDLC_STATE_DIR outside the project.";
    const stored = await showHistory(project, specRoot, change);
    hint =
      "Check the selected OpenSpec artifacts, harness-tasks mappings and named checks in harness.json.";
    const intake = await startIntake({ project: root, specRoot, change });
    if (intake.status === IntakeStatus.PlanningRequired) {
      console.log("Planning required before delivery");
      for (const task of intake.tasks) {
        const marker = task.checked ? "[x]" : "[ ]";
        console.log(`  ${marker} ${safeLabel(task.id)}  ${safeLabel(task.description)}`);
      }
      const [next] = intake.planning;
      if (next) {
        console.log(`Next step: ${safeLabel(next)}`);
      }
      return;
    }
    const tasks = taskRows(intake);
    for (const item of taskItems(tasks)) {
      console.log(`  ${item.value}  ${item.description}`);
    }
    return { project, base, specRoot, change, tasks, ...stored };
  } catch {
    console.error(hint);
    process.exitCode = 1;
  }
}
