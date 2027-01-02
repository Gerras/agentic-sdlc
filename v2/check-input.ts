import { chmodSync, cpSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { digest } from "./candidate.js";

const privateDirectoryMode = 0o700;
const checkDirectoryMode = 0o755;
const checkFileReadBits = 0o444;

/** Gives the unprivileged container user read access inside the private mount only. */
function allowCheckReads(root: string) {
  chmodSync(root, checkDirectoryMode);
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const stats = lstatSync(path);
    if (stats.isDirectory()) {
      chmodSync(path, checkDirectoryMode);
    } else if (stats.isFile() && stats.nlink === 1) {
      chmodSync(path, (stats.mode & 0o111) | checkFileReadBits);
    } else {
      throw new Error("Unsupported check input");
    }
  }
}

/** Copies a sealed baseline or attempt under a private parent for the single read-only mount. */
export function stageCheck(
  attempt: { root: string; candidate: { digest: string } },
  directory: string,
  id: string,
) {
  const staging = join(directory, `check-input-${id}`);
  mkdirSync(staging, { mode: privateDirectoryMode });
  const root = join(staging, "source");
  mkdirSync(root);
  cpSync(attempt.root, root, {
    recursive: true,
    filter: (path) => path !== join(attempt.root, ".git"),
  });
  if (process.platform !== "win32") {
    allowCheckReads(root);
  }
  if (digest(root) !== attempt.candidate.digest) {
    throw new Error("Check input does not reproduce the sealed candidate");
  }
  return root;
}
