import { isRecord } from "../intake/openspec.js";
import {
  GitFileMode,
  isRegularGitMode,
  TrackedChange,
  type WorkingInput,
} from "./manifest-files.js";

const sha256Digest = /^sha256:[0-9a-f]{64}$/u;

/** Recognizes a SHA-256 reference when decoding sealed Git inputs. */
export function isSha256Digest(value: unknown): value is string {
  return typeof value === "string" && sha256Digest.test(value);
}

/** Rejects paths that cannot be compared safely to a canonical repository scope. */
export function requireScopePath(path: string): void {
  if (
    /[\\:\p{Cc}]/u.test(path) ||
    path.split("/").some((part) => !part || part.endsWith(".") || part !== part.trimEnd())
  ) {
    throw new Error(`Cannot observe an unsafe candidate path: ${JSON.stringify(path)}`);
  }
}

/** Decodes the captured Git overlay and rejects malformed or duplicate paths. */
export function readTrackedChanges(value: unknown): Map<string, WorkingInput> {
  if (!Array.isArray(value)) {
    throw new Error("Invalid tracked changes in the sealed Git base");
  }
  const changes = new Map<string, WorkingInput>();
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.path !== "string" || changes.has(entry.path)) {
      throw new Error("Invalid tracked change in the sealed Git base");
    }
    const { path, change, mode, digest, gitDigest } = entry;
    requireScopePath(path);
    if (change === TrackedChange.Deleted) {
      changes.set(path, { path, change });
    } else if (
      change === TrackedChange.Present &&
      Object.values(GitFileMode).some((supported) => supported === mode) &&
      typeof mode === "string" &&
      isSha256Digest(digest) &&
      (gitDigest === undefined || (isRegularGitMode(mode) && isSha256Digest(gitDigest)))
    ) {
      changes.set(path, {
        path,
        change,
        mode,
        digest,
        ...(gitDigest === undefined ? {} : { gitDigest }),
      });
    } else {
      throw new Error("Invalid tracked change in the sealed Git base");
    }
  }
  return changes;
}
