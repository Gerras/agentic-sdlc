import { realpath } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";
import { isRunId } from "../../store/run-record.js";
import { hasCode } from "../intake/paths.js";
import { readGitText } from "./git-reader.js";
import { digestRecord } from "./manifest-digest.js";
import {
  GitFileMode,
  isCredentialPath,
  isRegularGitMode,
  type RegularGitMode,
  TrackedChange,
  type WorkingInput,
  workingInput,
} from "./manifest-files.js";
import { gitLineEndings } from "./manifest-line-endings.js";
import type { SelectedChange } from "./manifest-planning.js";
import { acceptancePatchFilename, reportFilename } from "./report-files.js";

export type { WorkingInput } from "./manifest-files.js";

type BaseIdentity = {
  readonly revision: string;
  readonly digest: string;
};

export type TrackedInput = {
  readonly path: string;
  readonly mode: string;
  readonly object: string;
};

export const BaseManifestKind = {
  Git: "git",
  PlanningFiles: "planning-files",
} as const;

export type SelectedTaskFile =
  | { readonly mode: RegularGitMode; readonly normalizeLineEndings: boolean }
  | { readonly mode: typeof GitFileMode.Symlink; readonly digest: string };

export type BaseManifest =
  | (BaseIdentity & {
      readonly kind: typeof BaseManifestKind.Git;
      readonly tree: string;
      readonly trackedChanges: readonly WorkingInput[];
      readonly taskFile: SelectedTaskFile | null;
    })
  | (BaseIdentity & { readonly kind: typeof BaseManifestKind.PlanningFiles });

function trackedInputs(lines: string, format: RegExp): TrackedInput[] {
  const inputs: TrackedInput[] = [];
  for (const line of lines.split("\0")) {
    if (line === "") {
      continue;
    }
    const [, mode, object, path] = format.exec(line) ?? [];
    if (mode === undefined || object === undefined || path === undefined) {
      throw new Error("Cannot capture an unresolved or invalid Git index");
    }
    inputs.push({ path, mode, object });
  }
  return inputs;
}

export async function readGitTree(project: string, tree: string): Promise<TrackedInput[]> {
  return trackedInputs(
    await readGitText(project, ["ls-tree", "-rz", "--full-tree", tree, "--"]),
    /^(\d+) \w+ ([a-f0-9]+)\t(.*)$/su,
  );
}

/** Identifies report projections to exclude from the candidate fingerprint. */
export function isGeneratedReportPath(changePath: string): boolean {
  if (changePath === reportFilename) {
    return true;
  }
  const [directory, runId, filename, ...rest] = changePath.split("/");
  return (
    directory === "runs" &&
    runId !== undefined &&
    isRunId(runId) &&
    (filename === reportFilename || filename === acceptancePatchFilename) &&
    rest.length === 0
  );
}

export async function isGitProjectRoot(project: string): Promise<boolean> {
  let root: string;
  try {
    root = (await readGitText(project, ["rev-parse", "--show-toplevel"])).trimEnd();
  } catch (error) {
    if (
      hasCode(error, "ENOENT") ||
      (error instanceof Error && error.message.includes("not a git repository"))
    ) {
      return false;
    }
    throw error;
  }
  return relative(project, await realpath(root)) === "";
}

export async function gitBaseRevision(project: string): Promise<string | undefined> {
  if (!(await isGitProjectRoot(project))) {
    return undefined;
  }
  // A recognized repository with no commits has no Git base to pin yet.
  return readGitText(project, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
    .then((revision) => revision.trim())
    .catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === 1) {
        return undefined;
      }
      throw error;
    });
}

export async function captureGitBase({
  project,
  specRoot,
  change,
}: SelectedChange): Promise<BaseManifest | undefined> {
  const revision = await gitBaseRevision(project);
  if (revision === undefined) {
    return undefined;
  }
  const [rawTree, head, rawIndex, rawSymlinks, rawFileMode] = await Promise.all([
    readGitText(project, ["rev-parse", `${revision}^{tree}`]),
    readGitTree(project, revision),
    readGitText(project, ["ls-files", "--stage", "-z"]),
    readGitText(project, ["config", "--type=bool", "--default=true", "--get", "core.symlinks"]),
    readGitText(project, ["config", "--type=bool", "--default=true", "--get", "core.filemode"]),
  ]);
  const changeRoot = relative(project, join(specRoot, "changes", change))
    .split(sep)
    .join("/");
  const taskPath = `${changeRoot}/tasks.md`;
  if (isCredentialPath(taskPath)) {
    throw new Error("Cannot pin a selected task file in a credential path");
  }
  const included = ({ path }: TrackedInput) => {
    if (path === taskPath || isCredentialPath(path)) {
      return false;
    }
    const changePath = /(?:^|\/)openspec\/changes\/(?:archive\/)?[^/]+\/(.+)$/su.exec(path)?.[1];
    return (
      changePath === undefined ||
      (!isGeneratedReportPath(changePath) &&
        !/^(?:\.harness-start|runs\/\.ledger(?:\.lock)?)$/u.test(changePath))
    );
  };
  const baseline = head.filter(included);
  const index = trackedInputs(rawIndex, /^(\d+) ([a-f0-9]+) 0\t(.*)$/su);
  const staged = new Map(index.map((entry) => [entry.path, entry]));
  const stagedDirectories = new Set<string>();
  for (const path of staged.keys()) {
    for (let parent = posix.dirname(path); parent !== "."; parent = posix.dirname(parent)) {
      stagedDirectories.add(parent);
    }
  }
  const byPath = new Map(baseline.map((entry) => [entry.path, entry]));
  const tracked = new Map(
    [...baseline, ...index.filter(included)].map((entry) => [entry.path, entry]),
  );
  const layout = {
    usesSymlinks: rawSymlinks.trim() === "true",
    tracksFileMode: rawFileMode.trim() === "true",
    staged,
    stagedDirectories,
    lineEndings: await gitLineEndings(project, [...tracked.keys(), taskPath]),
  };
  const trackedChanges: WorkingInput[] = [];
  for (const path of [...tracked.keys()].sort()) {
    const entry = tracked.get(path);
    if (entry === undefined) {
      throw new Error(`Missing tracked input: ${path}`);
    }
    const changed = await workingInput(project, entry, byPath.get(path), layout);
    if (changed !== undefined) {
      trackedChanges.push(changed);
    }
  }

  const taskHead = head.find(({ path }) => path === taskPath);
  const taskEntry = staged.get(taskPath) ??
    taskHead ?? {
      path: taskPath,
      mode: GitFileMode.Regular,
      // Only the object ID length is needed for an untracked regular file.
      object: revision,
    };
  const capturedTask = await workingInput(project, taskEntry, taskHead, layout, true);
  let taskFile: SelectedTaskFile | null = null;
  if (capturedTask?.change === TrackedChange.Present) {
    if (isRegularGitMode(capturedTask.mode)) {
      taskFile = {
        mode: capturedTask.mode,
        normalizeLineEndings: capturedTask.gitDigest !== undefined,
      };
    } else if (capturedTask.mode === GitFileMode.Symlink) {
      taskFile = { mode: capturedTask.mode, digest: capturedTask.digest };
    } else {
      throw new Error(`Cannot pin selected task file mode: ${capturedTask.mode}`);
    }
  }

  return {
    kind: BaseManifestKind.Git,
    revision,
    tree: rawTree.trim(),
    digest: digestRecord({ baseline, trackedChanges, taskFile }),
    trackedChanges,
    taskFile,
  };
}
