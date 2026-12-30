import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

const gitOutputLimitBytes = 16 * 1024 * 1024;
const gitTimeoutMs = 60_000;

const gitEnvironmentNames = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "LANG",
  "LC_ALL",
]);

/** Runs local Git without a new console, with a restricted environment and optional patch input. */
function gitBytes(cwd: string, args: readonly string[], input?: Buffer) {
  return execFileSync(
    "git",
    ["-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd,
      windowsHide: true,
      maxBuffer: gitOutputLimitBytes,
      timeout: gitTimeoutMs,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => gitEnvironmentNames.has(key.toUpperCase())),
        ),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
      },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      ...(input === undefined ? {} : { input }),
    },
  );
}

/** Decodes a Git result only when its UTF-8 representation preserves every byte. */
function gitText(bytes: Buffer) {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    throw new Error("Git output contains unsupported non-UTF-8 bytes");
  }
  return text;
}

/** Reads byte-preserving Git text output for metadata and paths. */
export function git(cwd: string, ...args: string[]) {
  return gitText(gitBytes(cwd, args));
}

/** Applies exact committed patch bytes through Git's stdin rather than a derived file. */
export function applyPatch(root: string, patch: Buffer) {
  gitBytes(root, ["apply", "--index", "-"], patch);
}

/** Reconstructs and validates exact UTF-8 patch bytes from committed candidate evidence. */
export function patchBytes(candidate: { diff: string; patchDigest: string }) {
  const bytes = Buffer.from(candidate.diff, "utf8");
  if (
    !candidate.diff.trim() ||
    createHash("sha256").update(bytes).digest("hex") !== candidate.patchDigest
  ) {
    throw new Error("Committed candidate patch digest changed");
  }
  return bytes;
}

/** Clones a supported pinned Git tree into a private directory, preserving user work. */
export function checkout(project: string, destination: string, revision: string) {
  const base = git(
    project,
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${revision}^{commit}`,
  ).trim();
  git(project, "clone", "--quiet", "--no-local", "--no-checkout", "--", project, destination);
  const modes = git(destination, "ls-tree", "-r", "-z", base).split("\0").filter(Boolean);
  if (modes.some((entry) => !/^(?:100644|100755) blob /u.test(entry))) {
    throw new Error("Pinned tree contains unsupported Git entries");
  }
  git(destination, "checkout", "--quiet", "--detach", base);
  return base;
}

/** Hashes exact candidate bytes, names and executable modes, rejecting linked or non-regular entries. */
export function digest(root: string) {
  if (!lstatSync(root).isDirectory() || realpathSync(root) !== root) {
    throw new Error("Candidate digest requires the original canonical directory");
  }
  const hash = createHash("sha256");
  /** Visits files in stable path order without traversing Git metadata or symlinks. */
  function visit(directory: string, prefix: string) {
    for (const item of readdirSync(directory).sort()) {
      if (prefix === "" && item === ".git") {
        continue;
      }
      const relative = prefix + item;
      const path = join(directory, item);
      const entry = lstatSync(path);
      if (entry.isDirectory()) {
        visit(path, `${relative}/`);
      } else if (entry.isFile() && entry.nlink === 1) {
        const contents = readFileSync(path);
        hash.update(JSON.stringify([relative, entry.mode & 0o111, contents.length]));
        hash.update(contents);
      } else {
        throw new Error(`Unsupported candidate entry: ${relative}`);
      }
    }
  }
  visit(root, "");
  return hash.digest("hex");
}

/** Refuses stale read-only role inputs before dispatch and checks for drift on return. */
export function requireWorkspaceDigest(root: string, expected: string, message: string) {
  if (digest(root) !== expected) {
    throw new Error(message);
  }
}

/** Reads all paths between two trees, including both sides of a move and forced additions. */
export function changedPaths(root: string, base: string, tree: string) {
  return git(root, "diff", "--name-only", "--no-renames", "-z", base, tree)
    .split("\0")
    .filter(Boolean);
}

/** Freezes the writer's actual changes for scope review before exporting any patch. */
export function stageTree(root: string, base: string) {
  const candidateDigest = digest(root);
  git(root, "add", "-A", "--force");
  const tree = git(root, "write-tree").trim();
  return { digest: candidateDigest, tree, paths: changedPaths(root, base, tree) };
}

/** Binds exact file bytes and the exported patch to the same reviewed Git tree. */
export function seal(root: string, base: string, staged = stageTree(root, base)) {
  for (const path of staged.paths) {
    const raw = git(root, "hash-object", "--no-filters", "--", path).trim();
    if (raw !== git(root, "rev-parse", `${staged.tree}:${path}`).trim()) {
      throw new Error(`Git did not seal the exact file bytes: ${path}`);
    }
  }
  const patch = gitBytes(root, [
    "diff",
    "--binary",
    "--full-index",
    "--no-ext-diff",
    "--no-textconv",
    base,
    staged.tree,
  ]);
  const diff = gitText(patch);
  if (!diff.trim()) {
    throw new Error("Implementer produced no candidate change");
  }
  return {
    ...staged,
    diff,
    patchDigest: createHash("sha256").update(patch).digest("hex"),
  };
}
