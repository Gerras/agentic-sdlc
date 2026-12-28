import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Pins the disposable fixture revision, then restores the original working tree file. */
export function commitFixture(
  target: { project: string; base: string },
  path: string,
  contents: string,
) {
  const file = join(target.project, path);
  const original = readFileSync(file, "utf8");
  writeFileSync(file, contents);
  const cwd = target.project;
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qam",
      "risk profile",
    ],
    { cwd },
  );
  target.base = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
  writeFileSync(file, original);
}

/** Supplies a committed policy that differs from the operator's working tree. */
export function commitRisk(target: { project: string; base: string }, riskPolicy: unknown) {
  const path = "openspec/harness.json";
  const profile = JSON.parse(readFileSync(join(target.project, path), "utf8"));
  commitFixture(target, path, JSON.stringify({ ...profile, riskPolicy }));
}
