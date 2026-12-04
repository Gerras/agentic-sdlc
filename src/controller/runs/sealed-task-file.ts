import { join, relative, sep } from "node:path";
import { isRecord } from "../intake/openspec.js";
import { digestGitBlob, readGitBlobText } from "./git-reader.js";
import type { SelectedTaskFile, TrackedInput } from "./manifest-base.js";
import { digestTasks } from "./manifest-digest.js";
import { GitFileMode, isRegularGitMode } from "./manifest-files.js";
import type { SelectedChange } from "./manifest-planning.js";
import { isSha256Digest } from "./sealed-tracked-changes.js";

/** Decodes the captured task file mode or the legacy marker for an unrecorded mode. */
function readMode(value: unknown): SelectedTaskFile | null | undefined {
  if (value === null || value === undefined) {
    return value;
  }
  if (isRecord(value)) {
    const { mode, digest, normalizeLineEndings } = value;
    if (isRegularGitMode(mode) && typeof normalizeLineEndings === "boolean") {
      return { mode, normalizeLineEndings };
    }
    if (mode === GitFileMode.Symlink && isSha256Digest(digest)) {
      return { mode, digest };
    }
  }
  throw new Error("Invalid selected task file in the sealed Git base");
}

/** Reads the sealed task-definition digest in the format used for Git comparison. */
function planningTaskDigest(value: unknown, change: string, canonical: boolean) {
  if (!Array.isArray(value)) {
    throw new Error("Invalid planning files in the sealed manifest");
  }
  const taskPath = `changes/${change}/tasks.md`;
  for (const file of value) {
    if (isRecord(file) && file.path === taskPath) {
      const digest = canonical ? file.gitDigest : file.digest;
      if (!isSha256Digest(digest)) {
        throw new Error("Invalid selected task digest in the sealed planning files");
      }
      return digest;
    }
  }
  return undefined;
}

/** Loads the task-file path, mode and definition digest from the sealed inputs. */
export function readSealedTaskFile(
  { project, specRoot, change }: SelectedChange,
  taskFile: unknown,
  planningFiles: unknown,
) {
  const changeRoot = relative(project, join(specRoot, "changes", change))
    .split(sep)
    .join("/");
  const selected = readMode(taskFile);
  const canonical =
    selected != null && "normalizeLineEndings" in selected && selected.normalizeLineEndings;
  return {
    changeRoot,
    path: `${changeRoot}/tasks.md`,
    selected,
    digest: planningTaskDigest(planningFiles, change, canonical),
  };
}

/** Compares a Git entry to the selected task file, ignoring checkbox progress and captured EOL conversion. */
export async function taskDefinitionChanged(
  project: string,
  { selected, digest }: ReturnType<typeof readSealedTaskFile>,
  before: TrackedInput | undefined,
  after: TrackedInput | undefined,
): Promise<boolean> {
  if (selected === null) {
    return after !== undefined;
  }
  // Older manifests pin task content separately and have only the HEAD mode.
  if (after?.mode !== (selected?.mode ?? before?.mode)) {
    return true;
  }
  if (
    after === undefined ||
    (selected === undefined && (digest === undefined || !isRegularGitMode(after.mode)))
  ) {
    return before?.object !== after?.object;
  }
  if (selected !== undefined && "digest" in selected) {
    return (await digestGitBlob(project, after.object)) !== selected.digest;
  }
  if (digest === undefined) {
    throw new Error("Missing selected task digest in the sealed planning files");
  }
  return digestTasks(await readGitBlobText(project, after.object)) !== digest;
}
