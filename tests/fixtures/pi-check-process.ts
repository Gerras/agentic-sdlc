import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const pollMs = 100;
const probeDeadlineMs = 60_000;

/** Reads the actual local Docker daemon; the test never starts or removes an unrelated process. */
export function docker(...args: string[]) {
  return execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
}

/** Waits for the actual process whose read-only input belongs to this run. */
export async function startedContainer(runId: string) {
  const deadline = Date.now() + probeDeadlineMs;
  while (Date.now() < deadline) {
    for (const id of docker(
      "ps",
      "--no-trunc",
      "--filter",
      "name=agentic-pi-",
      "--format",
      "{{.ID}}",
    )
      .split(/\r?\n/u)
      .filter(Boolean)) {
      try {
        const mounts = docker("inspect", "--format", "{{json .Mounts}}", id);
        if (mounts.includes(runId)) {
          const name = docker("inspect", "--format", "{{.Name}}", id);
          assert.match(docker("top", id), /node.*--test/u);
          return { id, name };
        }
      } catch {
        // An unrelated check may finish between list and inspect.
      }
    }
    await setTimeout(pollMs);
  }
  throw new Error("The real check did not start");
}

/** Commits a controlled fixture's exact named test source before admission. */
export function replaceCheckSource(target: { project: string; base: string }, source: string) {
  writeFileSync(join(target.project, "checks", "quantity.test.mjs"), source);
  execFileSync("git", ["add", "checks/quantity.test.mjs"], { cwd: target.project });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "qualify check",
    ],
    { cwd: target.project },
  );
  target.base = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: target.project,
    encoding: "utf8",
  }).trim();
}

/** Commits a changed fixture test callback before admission. */
export function qualifyCheck(target: { project: string; base: string }, body: string) {
  const file = join(target.project, "checks", "quantity.test.mjs");
  replaceCheckSource(
    target,
    readFileSync(file, "utf8").replace('() => assert.equal(formatQuantity(0), "0")', body),
  );
}

/** Counts actual staged check launch directories as well as daemon-assigned receipt IDs. */
export function checkInputs(directory: string) {
  return readdirSync(directory)
    .filter((entry) => entry.startsWith("check-input-"))
    .sort();
}
