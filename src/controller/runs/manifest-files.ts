import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { type FileHandle, lstat, open, readlink } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { containedExisting, hasCode } from "../intake/paths.js";
import type { TrackedInput } from "./manifest-base.js";
import { digestBytes } from "./manifest-digest.js";
import {
  type LineEndings,
  lineEndingDigest,
  useNormalizedLineEndings,
} from "./manifest-line-endings.js";

export const TrackedChange = {
  Deleted: "deleted",
  Present: "present",
} as const;

export const GitFileMode = {
  Regular: "100644",
  Executable: "100755",
  Symlink: "120000",
  Gitlink: "160000",
} as const;

export type RegularGitMode = typeof GitFileMode.Regular | typeof GitFileMode.Executable;

export function isRegularGitMode(mode: unknown): mode is RegularGitMode {
  return mode === GitFileMode.Regular || mode === GitFileMode.Executable;
}

export type WorkingInput =
  | { readonly path: string; readonly change: typeof TrackedChange.Deleted }
  | {
      readonly path: string;
      readonly change: typeof TrackedChange.Present;
      readonly mode: string;
      readonly digest: string;
      readonly gitDigest?: string;
    };

function matches(before: Stats, after: Stats): boolean {
  return (
    after.isFile() &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
  );
}

export async function readStableFile<T>(
  filename: string,
  identity: Stats,
  read: (file: FileHandle) => Promise<T>,
): Promise<T> {
  const file = await open(filename, "r");
  try {
    if (!matches(identity, await file.stat())) {
      throw new Error(`Input changed before capture: ${filename}`);
    }
    const value = await read(file);
    if (!matches(identity, await file.stat())) {
      throw new Error(`Input changed during capture: ${filename}`);
    }
    return value;
  } finally {
    await file.close();
  }
}

export function isCredentialPath(path: string): boolean {
  return path
    .split(/[\\/]/u)
    .some((name) =>
      /^(?:\.git|\.env(?:\..*)?|\.netrc|\.npmrc|\.pypirc|\.ssh|\.aws|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|credentials(?:\..*)?|[^/]+\.(?:key|pem|pfx|p12))$/iu.test(
        name,
      ),
    );
}

type WorkingLayout = {
  readonly usesSymlinks: boolean;
  readonly tracksFileMode: boolean;
  readonly staged: ReadonlyMap<string, TrackedInput>;
  readonly stagedDirectories: ReadonlySet<string>;
  readonly lineEndings: ReadonlyMap<string, LineEndings>;
};

async function requireUnlinkedParent(project: string, filename: string, path: string) {
  const parent = dirname(filename);
  if ((await containedExisting(project, parent)) !== parent) {
    throw new Error(`Cannot pin tracked path through a linked directory: ${path}`);
  }
}

export async function workingInput(
  project: string,
  { path, mode, object }: TrackedInput,
  head: TrackedInput | undefined,
  { usesSymlinks, tracksFileMode, staged, stagedDirectories, lineEndings }: WorkingLayout,
  preserveSelectedTask = false,
): Promise<WorkingInput | undefined> {
  const filename = join(project, path);
  try {
    if (!staged.has(path)) {
      // A staged leaf can replace a HEAD directory, including via a symlink.
      for (let parent = posix.dirname(path); parent !== "."; parent = posix.dirname(parent)) {
        if (staged.has(parent)) {
          const replacement = join(project, parent);
          await requireUnlinkedParent(project, replacement, path);
          if (!(await lstat(replacement)).isDirectory()) {
            return { path, change: TrackedChange.Deleted };
          }
          break;
        }
      }
    }
    await requireUnlinkedParent(project, filename, path);
    const stat = await lstat(filename);
    if (stat.isDirectory() && stagedDirectories.has(path)) {
      return { path, change: TrackedChange.Deleted };
    }
    if (stat.isDirectory() && mode === GitFileMode.Gitlink) {
      // The parent repository pins the gitlink. Nested worktree contents are outside this base.
      return !preserveSelectedTask && head?.object === object
        ? undefined
        : { path, change: TrackedChange.Present, mode, digest: digestBytes(object) };
    }
    if (stat.isSymbolicLink()) {
      const bytes = await readlink(filename, { encoding: "buffer" });
      const hash = createHash(object.length === 64 ? "sha256" : "sha1")
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest("hex");
      return !preserveSelectedTask && head?.mode === GitFileMode.Symlink && head.object === hash
        ? undefined
        : {
            path,
            change: TrackedChange.Present,
            mode: GitFileMode.Symlink,
            digest: digestBytes(bytes),
          };
    }
    if (!stat.isFile()) {
      throw new Error(`Cannot pin a non-file tracked input: ${path}`);
    }
    const fileMode = stat.mode & 0o100 ? GitFileMode.Executable : GitFileMode.Regular;
    const emulatedLink = mode === GitFileMode.Symlink && !usesSymlinks;
    const index = staged.get(path);
    const indexPermissions =
      isRegularGitMode(index?.mode) &&
      (process.platform === "win32" ||
        !tracksFileMode ||
        (preserveSelectedTask && mode !== head?.mode));
    const workingMode = emulatedLink || indexPermissions ? mode : fileMode;
    const sha256 = createHash("sha256");
    const gitBlob = createHash(object.length === 64 ? "sha256" : "sha1").update(
      `blob ${stat.size}\0`,
    );
    const policy = lineEndings.get(path);
    const normalized = isRegularGitMode(workingMode) ? lineEndingDigest(policy) : undefined;
    await readStableFile(filename, stat, async (file) => {
      for await (const bytes of file.createReadStream({ autoClose: false })) {
        sha256.update(bytes);
        gitBlob.update(bytes);
        normalized?.update(bytes);
      }
    });
    const unchanged = workingMode === head?.mode && gitBlob.digest("hex") === head.object;
    if (unchanged && !preserveSelectedTask) {
      return undefined;
    }
    const indexBlob = isRegularGitMode(index?.mode) ? index?.object : undefined;
    const gitDigest =
      !unchanged &&
      normalized !== undefined &&
      (await useNormalizedLineEndings(project, policy, indexBlob, normalized))
        ? normalized.digest()
        : undefined;
    return {
      path,
      change: TrackedChange.Present,
      mode: workingMode,
      digest: `sha256:${sha256.digest("hex")}`,
      ...(gitDigest === undefined ? {} : { gitDigest }),
    };
  } catch (error) {
    if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) {
      return head === undefined ? undefined : { path, change: TrackedChange.Deleted };
    }
    throw error;
  }
}
