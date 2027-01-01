import { mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, posix } from "node:path";
import { IntakeStatus } from "../src/controller/intake/intake-status.js";
import { listChanges } from "../src/controller/intake/openspec.js";
import { startIntake } from "../src/controller/intake/start.js";
import { checkout, git } from "./candidate.js";
import { showHistory } from "./cli-history.js";
import { pickRow, taskItems } from "./cli-picker.js";
import { safeLabel } from "./progress-activity.js";
import { outside } from "./start-inputs.js";
import { taskRows } from "./task-view.js";

const shortCommitLength = 12;

/** Picks a single committed root or the closest enclosing project in a multi-root repository. */
function selectRoot(project: string, base: string) {
  const files = git(project, "ls-tree", "-r", "--name-only", "-z", base).split("\0");
  const roots = files
    .filter((file) => /(?:^|\/)openspec\/config\.ya?ml$/u.test(file))
    .map(posix.dirname);
  if (roots.length <= 1) {
    return roots[0];
  }
  const cwd = realpathSync(process.cwd());
  return roots
    .filter((root) => !outside(join(project, posix.dirname(root)), cwd))
    .sort((a, b) => b.length - a.length)[0];
}

/** Inspects only HEAD, without loading a model, reserving a run or using local edits. */
export async function browse() {
  let hint = "Run agentic-sdlc start inside a Git repository with a committed revision.";
  try {
    const project = realpathSync(git(process.cwd(), "rev-parse", "--show-toplevel").trimEnd());
    const base = git(project, "rev-parse", "--verify", "HEAD").trim();
    hint = "Commit an openspec/config.yaml or run start under one of the configured projects.";
    const specRoot = selectRoot(project, base);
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
    if (changes.length === 0) {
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
    const choices = new Set(rows.map((row) => row.value));
    const change = await pickRow(title, rows, choices, "inspects");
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
