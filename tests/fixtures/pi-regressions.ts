import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Stages an unrelated marker in an alternate index at a newer revision than the admitted base. */
export function alternateIndex(project: string) {
  const indexPath = join(dirname(project), "operator.index");
  const normalGit = (args: string[], env = process.env) =>
    execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: project,
      env,
      stdio: "pipe",
    });
  writeFileSync(join(project, "newer.txt"), "newer revision\n");
  normalGit(["add", "newer.txt"]);
  normalGit([
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--no-gpg-sign",
    "-qm",
    "newer",
  ]);
  const env = { ...process.env, GIT_INDEX_FILE: indexPath };
  normalGit(["read-tree", "HEAD"], env);
  writeFileSync(join(project, "staged-marker.txt"), "operator staged bytes\n");
  normalGit(["add", "staged-marker.txt"], env);
  const bytes = readFileSync(indexPath);
  assert.match(normalGit(["ls-files", "--stage"], env).toString(), /staged-marker\.txt/u);
  return { indexPath, bytes };
}

/** Prepares synthetic outside paths and proves the observation preload sees real metadata calls. */
export function metadataProbe(project: string) {
  const root = join(dirname(project), "probe-outside");
  const log = join(dirname(project), "metadata-probe.log");
  mkdirSync(root);
  for (const name of ["read", "edit", "write"]) {
    writeFileSync(join(root, `${name}.txt`), "outside sentinel\n");
  }
  const preload = new URL("./pi-metadata-probe.js", import.meta.url).href;
  const env = { PI_METADATA_PROBE_LOG: log, PI_METADATA_PROBE_ROOT: root };
  execFileSync(
    process.execPath,
    [
      "--import",
      preload,
      "--input-type=module",
      "-e",
      'import { access, realpath } from "node:fs/promises"; await access(process.argv[1]); await realpath(process.argv[1]);',
      join(root, "read.txt"),
    ],
    { env: { ...process.env, ...env }, stdio: "pipe" },
  );
  const observed = readFileSync(log, "utf8");
  assert.match(observed, /access /u);
  assert.match(observed, /realpath /u);
  writeFileSync(log, "");
  return { root, log, preload, env };
}
