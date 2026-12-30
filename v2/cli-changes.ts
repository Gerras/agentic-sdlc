import { mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, posix } from "node:path";
import { listChanges } from "../src/controller/intake/openspec.js";
import { checkout, git } from "./candidate.js";
import { safeLabel } from "./progress-activity.js";
import { outside } from "./start-inputs.js";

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
    console.log(
      `${safeLabel(repository)} | ${safeLabel(specRoot)} | ${base.slice(0, shortCommitLength)} | read-only`,
    );
    if (changes.length === 0) {
      console.log("No active OpenSpec changes in HEAD.");
      return;
    }
    for (const change of changes) {
      console.log(
        `${safeLabel(change.name)}  ${change.completedTasks}/${change.totalTasks} tasks complete`,
      );
    }
    console.log(
      "From the Git root, use agentic-sdlc start --list-tasks --spec-root <root> --change <change>.",
    );
  } catch {
    console.error(hint);
    process.exitCode = 1;
  }
}
