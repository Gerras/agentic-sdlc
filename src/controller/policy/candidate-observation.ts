import { isAbsolute } from "node:path";
import type { RunRecord } from "../../store/run-record.js";
import { isRecord } from "../intake/openspec.js";
import { digestGitBlob, readGitText } from "../runs/git-reader.js";
import {
  BaseManifestKind,
  isGeneratedReportPath,
  isGitProjectRoot,
  readGitTree,
  type TrackedInput,
} from "../runs/manifest-base.js";
import { digestBytes } from "../runs/manifest-digest.js";
import { GitFileMode, TrackedChange } from "../runs/manifest-files.js";
import { verifiedManifest } from "../runs/sealed-inputs.js";
import { readSealedTaskFile, taskDefinitionChanged } from "../runs/sealed-task-file.js";
import { readTrackedChanges, requireScopePath } from "../runs/sealed-tracked-changes.js";

const gitOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

async function treeByPath(project: string, revision: string): Promise<Map<string, TrackedInput>> {
  const entries = await readGitTree(project, revision);
  const tree = new Map(entries.map((entry) => [entry.path, entry]));
  if (tree.size !== entries.length) {
    throw new Error("Cannot observe a Git tree with duplicate paths");
  }
  return tree;
}

async function candidateDigest(project: string, { mode, object }: TrackedInput): Promise<string> {
  // A submodule entry pins the other repository's commit ID without reading its worktree.
  if (mode === GitFileMode.Gitlink) {
    return digestBytes(object);
  }
  return digestGitBlob(project, object);
}

/** Compares a committed candidate with the sealed checkout to determine its policy scope. */
export async function observeCandidate(
  run: RunRecord,
  candidate: string,
): Promise<{ revision: string; scope: string[] }> {
  const { manifest, baseRevision } = verifiedManifest(run);
  const { base, target } = manifest;
  if (!isRecord(base) || base.kind !== BaseManifestKind.Git) {
    throw new Error("Candidate observation requires a sealed Git base");
  }
  if (
    !gitOid.test(baseRevision) ||
    typeof base.tree !== "string" ||
    base.tree.length !== baseRevision.length ||
    !gitOid.test(base.tree)
  ) {
    throw new Error("Invalid revision or tree in the sealed Git base");
  }
  const revision = candidate.toLowerCase();
  if (revision.length !== baseRevision.length || !gitOid.test(revision)) {
    throw new Error("Candidate must be a full Git commit object ID");
  }
  const { project } = run;
  if (
    !isRecord(target) ||
    target.project !== project ||
    target.specRoot !== run.specRoot ||
    target.change !== run.change ||
    !isAbsolute(project) ||
    !(await isGitProjectRoot(project))
  ) {
    throw new Error("Candidate observation requires the run's sealed Git project root");
  }
  const resolved = await readGitText(project, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${revision}^{commit}`,
  ]).catch((cause: unknown) => {
    throw new Error("Candidate Git commit is missing or invalid", { cause });
  });
  if (resolved.trim() !== revision) {
    throw new Error("Candidate must identify the Git commit directly");
  }

  const dirty = readTrackedChanges(base.trackedChanges);
  const [baseline, proposed] = await Promise.all([
    treeByPath(project, base.tree),
    treeByPath(project, revision),
  ]);
  const taskFile = readSealedTaskFile(run, base.taskFile, manifest.planningFiles);
  const { changeRoot, path: taskPath } = taskFile;
  const paths = new Set([...baseline.keys(), ...proposed.keys(), ...dirty.keys(), taskPath]);
  const scope: string[] = [];
  for (const path of paths) {
    const before = baseline.get(path);
    const after = proposed.get(path);
    if (
      (!before || before.mode === GitFileMode.Regular) &&
      (!after || after.mode === GitFileMode.Regular) &&
      path.startsWith(`${changeRoot}/`) &&
      isGeneratedReportPath(path.slice(changeRoot.length + 1))
    ) {
      continue;
    }
    const captured = dirty.get(path);
    let changed = before?.object !== after?.object || before?.mode !== after?.mode;
    // The sealed base overlays tracked working changes on HEAD. An edit that is
    // absent from the commit is still a difference when it was present at intake.
    if (captured?.change === TrackedChange.Deleted) {
      changed = after !== undefined;
    } else if (captured?.change === TrackedChange.Present) {
      changed =
        after?.mode !== captured.mode ||
        (await candidateDigest(project, after)) !== (captured.gitDigest ?? captured.digest);
    } else if (path === taskPath) {
      changed = await taskDefinitionChanged(project, taskFile, before, after);
    }
    if (changed) {
      requireScopePath(path);
      scope.push(path);
    }
  }
  return { revision, scope: scope.sort() };
}
