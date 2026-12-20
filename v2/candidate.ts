import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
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

/** Runs local Git with only platform environment values and supervisor-owned Git settings. */
function gitBytes(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd,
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
      stdio: ["ignore", "pipe", "pipe"],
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
  return gitText(gitBytes(cwd, ...args));
}

/** Clones the pinned base to a private directory, preserving all working-tree user modifications. */
export function checkout(project: string, destination: string, revision: string) {
  const base = git(
    project,
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${revision}^{commit}`,
  ).trim();
  git(project, "clone", "--quiet", "--no-local", "--no-checkout", "--", project, destination);
  git(destination, "checkout", "--quiet", "--detach", base);
  return base;
}

/** Hashes the exact candidate file bytes, names and executable modes; rejects non-regular entries. */
export function digest(root: string) {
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
      } else if (entry.isFile()) {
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

/** Records the actual workspace digest and exportable Git patch after the implementer has stopped. */
export function seal(root: string, base: string) {
  const candidateDigest = digest(root);
  git(root, "add", "-A", "--force");
  const tree = git(root, "write-tree").trim();
  const changed = git(root, "diff", "--cached", "--name-only", "-z", base)
    .split("\0")
    .filter(Boolean);
  for (const path of changed) {
    const raw = git(root, "hash-object", "--no-filters", "--", path).trim();
    if (raw !== git(root, "rev-parse", `:${path}`).trim()) {
      throw new Error(`Git did not seal the exact file bytes: ${path}`);
    }
  }
  const patch = gitBytes(
    root,
    "diff",
    "--cached",
    "--binary",
    "--full-index",
    "--no-ext-diff",
    "--no-textconv",
    base,
  );
  const diff = gitText(patch);
  if (!diff.trim()) {
    throw new Error("Implementer produced no candidate change");
  }
  return {
    digest: candidateDigest,
    tree,
    diff,
    patchDigest: createHash("sha256").update(patch).digest("hex"),
  };
}
