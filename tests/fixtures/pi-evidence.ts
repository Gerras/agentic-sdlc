import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Attempt } from "../../v2/attempt.js";
import { digest } from "../../v2/candidate.js";

const gitTimeoutMs = 30_000;

/** Reproduces the sealed tree and exact file digest from the exported patch on a separate clean base. */
export function reproducePatch(
  project: string,
  base: string,
  attempt: Attempt,
  destination: string,
) {
  /** Executes actual fixture Git with stable checkout settings and no filesystem-monitor daemon. */
  function git(cwd: string, ...args: string[]) {
    return execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", ...args],
      { cwd, encoding: "utf8", timeout: gitTimeoutMs, stdio: ["ignore", "pipe", "pipe"] },
    );
  }
  assert.equal(
    createHash("sha256").update(readFileSync(attempt.patchPath)).digest("hex"),
    attempt.candidate.patchDigest,
  );
  git(project, "clone", "--no-local", "--no-checkout", "--", project, destination);
  git(destination, "checkout", "--detach", base);
  git(destination, "apply", "--index", attempt.patchPath);
  assert.equal(git(destination, "write-tree").trim(), attempt.candidate.tree);
  assert.equal(digest(destination), attempt.candidate.digest);
}
