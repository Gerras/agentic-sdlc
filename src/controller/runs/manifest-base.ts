import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";
import { promisify } from "node:util";
import { bytesPerMebibyte } from "../bytes.js";
import { hasCode } from "../intake/paths.js";
import { digestRecord } from "./manifest-digest.js";
import { isCredentialPath, type WorkingInput, workingInput } from "./manifest-files.js";
import type { SelectedChange } from "./manifest-planning.js";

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

export type BaseManifest =
  | (BaseIdentity & {
      readonly kind: typeof BaseManifestKind.Git;
      readonly tree: string;
      readonly trackedChanges: readonly WorkingInput[];
    })
  | (BaseIdentity & { readonly kind: typeof BaseManifestKind.PlanningFiles });

const exec = promisify(execFile);
const gitOutputLimitBytes = 64 * bytesPerMebibyte;
const gitEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_REPLACE_OBJECTS: "1",
};
for (const name of [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
]) {
  delete gitEnv[name];
}

async function git(project: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd: project,
    env: gitEnv,
    maxBuffer: gitOutputLimitBytes,
    windowsHide: true,
  });
  return stdout;
}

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

export async function gitBaseRevision(project: string): Promise<string | undefined> {
  let root: string;
  try {
    root = (await git(project, ["rev-parse", "--show-toplevel"])).trimEnd();
  } catch (error) {
    if (
      hasCode(error, "ENOENT") ||
      (error instanceof Error && error.message.includes("not a git repository"))
    ) {
      return undefined;
    }
    throw error;
  }
  if (relative(project, await realpath(root)) !== "") {
    return undefined;
  }
  // A recognized repository with no commits has no Git base to pin yet.
  return git(project, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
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
  const [rawTree, rawHead, rawIndex, rawSymlinks] = await Promise.all([
    git(project, ["rev-parse", `${revision}^{tree}`]),
    git(project, ["ls-tree", "-rz", revision]),
    git(project, ["ls-files", "--stage", "-z"]),
    git(project, ["config", "--type=bool", "--default=true", "--get", "core.symlinks"]),
  ]);
  const changeRoot = relative(project, join(specRoot, "changes", change))
    .split(sep)
    .join("/");
  const included = ({ path }: TrackedInput) =>
    path !== `${changeRoot}/tasks.md` &&
    path !== `${changeRoot}/runs/.ledger.lock` &&
    !isCredentialPath(path) &&
    !/(?:^|\/)openspec\/changes\/(?:archive\/)?[^/]+\/(?:\.harness-start|runs\/\.ledger(?:\.lock)?|(?:runs\/[^/]+\/)?verification\.md)$/u.test(
      path,
    );
  const baseline = trackedInputs(rawHead, /^(\d+) \w+ ([a-f0-9]+)\t(.*)$/su).filter(included);
  const staged = trackedInputs(rawIndex, /^(\d+) ([a-f0-9]+) 0\t(.*)$/su);
  const stagedPaths = new Set(staged.map(({ path }) => path));
  const stagedDirectories = new Set<string>();
  for (const path of stagedPaths) {
    for (let parent = posix.dirname(path); parent !== "."; parent = posix.dirname(parent)) {
      stagedDirectories.add(parent);
    }
  }
  const usesSymlinks = rawSymlinks.trim() === "true";
  const byPath = new Map(baseline.map((entry) => [entry.path, entry]));
  const tracked = new Map(
    [...baseline, ...staged.filter(included)].map((entry) => [entry.path, entry]),
  );
  const trackedChanges: WorkingInput[] = [];
  for (const path of [...tracked.keys()].sort()) {
    const entry = tracked.get(path);
    if (entry === undefined) {
      throw new Error(`Missing tracked input: ${path}`);
    }
    const changed = await workingInput(project, entry, byPath.get(path), {
      usesSymlinks,
      stagedPaths,
      stagedDirectories,
    });
    if (changed !== undefined) {
      trackedChanges.push(changed);
    }
  }

  return {
    kind: BaseManifestKind.Git,
    revision,
    tree: rawTree.trim(),
    digest: digestRecord({ baseline, trackedChanges }),
    trackedChanges,
  };
}
