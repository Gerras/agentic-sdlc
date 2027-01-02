import { realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { git } from "./candidate.js";
import { outside } from "./start-inputs.js";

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
  const match = roots
    .filter((root) => !outside(join(project, posix.dirname(root)), cwd))
    .sort((a, b) => b.length - a.length)[0];
  if (!match) {
    throw new Error("Choose one of the configured projects.");
  }
  return match;
}

/** Freezes the repository and HEAD before the operator selects a workflow. */
export function currentProject() {
  const project = realpathSync(git(process.cwd(), "rev-parse", "--show-toplevel").trimEnd());
  const base = git(project, "rev-parse", "--verify", "HEAD").trim();
  return { project, base, specRoot: selectRoot(project, base) };
}
