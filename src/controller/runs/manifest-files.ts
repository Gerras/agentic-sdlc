import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { type FileHandle, lstat, open, readlink } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { containedExisting, hasCode } from "../intake/paths.js";
import type { TrackedInput, WorkingInput } from "./manifest-base.js";
import { digestBytes } from "./manifest-digest.js";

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
  readonly stagedPaths: ReadonlySet<string>;
  readonly stagedDirectories: ReadonlySet<string>;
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
  { usesSymlinks, stagedPaths, stagedDirectories }: WorkingLayout,
): Promise<WorkingInput | undefined> {
  const filename = join(project, path);
  try {
    if (!stagedPaths.has(path)) {
      // A staged leaf can replace a HEAD directory, including via a symlink.
      for (let parent = posix.dirname(path); parent !== "."; parent = posix.dirname(parent)) {
        if (stagedPaths.has(parent)) {
          const replacement = join(project, parent);
          await requireUnlinkedParent(project, replacement, path);
          if (!(await lstat(replacement)).isDirectory()) {
            return { path, change: "deleted" };
          }
          break;
        }
      }
    }
    await requireUnlinkedParent(project, filename, path);
    const stat = await lstat(filename);
    if (stat.isDirectory() && stagedDirectories.has(path)) {
      return { path, change: "deleted" };
    }
    if (stat.isDirectory() && mode === "160000") {
      // The parent repository pins the gitlink. Nested worktree contents are outside this base.
      return head?.object === object
        ? undefined
        : { path, change: "present", mode, digest: digestBytes(object) };
    }
    if (stat.isSymbolicLink()) {
      const bytes = await readlink(filename, { encoding: "buffer" });
      const hash = createHash(object.length === 64 ? "sha256" : "sha1")
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest("hex");
      return head?.mode === "120000" && head.object === hash
        ? undefined
        : { path, change: "present", mode: "120000", digest: digestBytes(bytes) };
    }
    if (!stat.isFile()) {
      throw new Error(`Cannot pin a non-file tracked input: ${path}`);
    }
    const fileMode = stat.mode & 0o100 ? "100755" : "100644";
    const emulatedLink = mode === "120000" && !usesSymlinks;
    const indexPermissions =
      process.platform === "win32" && (mode === "100644" || mode === "100755");
    const workingMode = emulatedLink || indexPermissions ? mode : fileMode;
    const sha256 = createHash("sha256");
    const gitBlob = createHash(object.length === 64 ? "sha256" : "sha1").update(
      `blob ${stat.size}\0`,
    );
    await readStableFile(filename, stat, async (file) => {
      for await (const bytes of file.createReadStream({ autoClose: false })) {
        sha256.update(bytes);
        gitBlob.update(bytes);
      }
    });
    const unchanged = workingMode === head?.mode && gitBlob.digest("hex") === head.object;
    return unchanged
      ? undefined
      : { path, change: "present", mode: workingMode, digest: `sha256:${sha256.digest("hex")}` };
  } catch (error) {
    if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) {
      return head === undefined ? undefined : { path, change: "deleted" };
    }
    throw error;
  }
}
