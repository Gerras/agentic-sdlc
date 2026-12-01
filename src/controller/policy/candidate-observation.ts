import { isAbsolute, relative, sep } from "node:path";
import type { RunRecord } from "../../store/run-record.js";
import { isRecord } from "../intake/openspec.js";
import { readGit, readGitText } from "../runs/git-reader.js";
import {
  BaseManifestKind,
  isGeneratedReportPath,
  isGitProjectRoot,
  readGitTree,
  type TrackedInput,
  type WorkingInput,
} from "../runs/manifest-base.js";
import { digestBytes, digestTasks } from "../runs/manifest-digest.js";
import { GitFileMode, TrackedChange } from "../runs/manifest-files.js";
import { verifiedManifest } from "../runs/sealed-inputs.js";

const gitOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

function requireScopePath(path: string): void {
  if (
    /[\\:\p{Cc}]/u.test(path) ||
    path.split("/").some((part) => !part || part.endsWith(".") || part !== part.trimEnd())
  ) {
    throw new Error(`Cannot observe an unsafe candidate path: ${JSON.stringify(path)}`);
  }
}

function readTrackedChanges(value: unknown): Map<string, WorkingInput> {
  if (!Array.isArray(value)) {
    throw new Error("Invalid tracked changes in the sealed Git base");
  }
  const changes = new Map<string, WorkingInput>();
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.path !== "string" || changes.has(entry.path)) {
      throw new Error("Invalid tracked change in the sealed Git base");
    }
    const { path, change, mode, digest } = entry;
    requireScopePath(path);
    if (change === TrackedChange.Deleted) {
      changes.set(path, { path, change });
    } else if (
      change === TrackedChange.Present &&
      Object.values(GitFileMode).some((supported) => supported === mode) &&
      typeof mode === "string" &&
      typeof digest === "string" &&
      /^sha256:[0-9a-f]{64}$/u.test(digest)
    ) {
      changes.set(path, { path, change, mode, digest });
    } else {
      throw new Error("Invalid tracked change in the sealed Git base");
    }
  }
  return changes;
}

function planningTaskDigest(value: unknown, change: string): string | undefined {
  if (!Array.isArray(value)) {
    throw new Error("Invalid planning files in the sealed manifest");
  }
  const taskPath = `changes/${change}/tasks.md`;
  for (const file of value) {
    if (isRecord(file) && file.path === taskPath && typeof file.digest === "string") {
      return file.digest;
    }
  }
  return undefined;
}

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
  return digestBytes(await readGit(project, ["cat-file", "blob", object]));
}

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
  const changeRoot = `${relative(project, run.specRoot).split(sep).join("/")}/changes/${run.change}`;
  const taskDigest = planningTaskDigest(manifest.planningFiles, run.change);
  const paths = new Set([...baseline.keys(), ...proposed.keys(), ...dirty.keys()]);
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
        (await candidateDigest(project, after)) !== captured.digest;
    } else if (
      path === `${changeRoot}/tasks.md` &&
      taskDigest !== undefined &&
      before?.mode === after?.mode &&
      (after?.mode === GitFileMode.Regular || after?.mode === GitFileMode.Executable)
    ) {
      // Intake pins task definitions separately because checkboxes record shared progress.
      const tasks = await readGitText(project, ["cat-file", "blob", after.object]);
      changed = digestTasks(tasks) !== taskDigest;
    }
    if (changed) {
      requireScopePath(path);
      scope.push(path);
    }
  }
  return { revision, scope: scope.sort() };
}
