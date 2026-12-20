import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const checkTimeoutMs = 60_000;
const checkOutputLimitBytes = 1024 * 1024;
const checkMemoryMiB = 256;
const checkProcessLimit = 48;
const checkCpuLimit = 1;
const checkImage = "node@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f";

export const CheckPhase = { PreReview: "pre-review", Acceptance: "acceptance" } as const;
/** Determines when a required check first executes in the delivery loop. */
export type CheckPhase = (typeof CheckPhase)[keyof typeof CheckPhase];

/** One approved Node test file and the exact number of independently expected tests. */
export interface NamedCheck {
  name: string;
  file: string;
  tests: number;
  phase: CheckPhase;
}

/** Resolves the mapped check to a trusted, committed check profile before model dispatch. */
export function namedCheck(specRoot: string, name: string): NamedCheck {
  const data: unknown = JSON.parse(readFileSync(join(specRoot, "harness.json"), "utf8"));
  if (!data || typeof data !== "object" || !("checkProfiles" in data)) {
    throw new Error("harness.json must declare checkProfiles");
  }
  const profiles = data.checkProfiles;
  if (!profiles || typeof profiles !== "object" || !Object.hasOwn(profiles, name)) {
    throw new Error(`Missing named check profile: ${name}`);
  }
  const profile: unknown = Object.getOwnPropertyDescriptor(profiles, name)?.value;
  if (
    !profile ||
    typeof profile !== "object" ||
    !("file" in profile) ||
    !("tests" in profile) ||
    typeof profile.file !== "string" ||
    !/^[\w.-]+(?:\/[\w.-]+)*\.mjs$/u.test(profile.file) ||
    profile.file.split("/").some((part) => part === "." || part === ".." || part === ".git") ||
    typeof profile.tests !== "number" ||
    !Number.isSafeInteger(profile.tests) ||
    profile.tests <= 0
  ) {
    throw new Error(`Invalid Node test profile: ${name}`);
  }
  const phase = "phase" in profile ? profile.phase : CheckPhase.PreReview;
  if (phase !== CheckPhase.PreReview && phase !== CheckPhase.Acceptance) {
    throw new Error(`Invalid check phase: ${name}`);
  }
  return { name, file: profile.file, tests: profile.tests, phase };
}

/** Executes the named check in a read-only, networkless container and independently observes TAP. */
export function runCheck(
  root: string,
  candidateDigest: string,
  check: NamedCheck,
  invocationId: string,
) {
  const source = `source=${root}`;
  const mountSource = /[",]/u.test(source) ? `"${source.replaceAll('"', '""')}"` : source;
  const result = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--name",
      `agentic-pi-${invocationId}`,
      "--pull=never",
      "--network=none",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user=65534:65534",
      `--memory=${checkMemoryMiB}m`,
      `--pids-limit=${checkProcessLimit}`,
      `--cpus=${checkCpuLimit}`,
      "--mount",
      `type=bind,${mountSource},target=/candidate,readonly`,
      "--workdir=/candidate",
      "--entrypoint=/usr/local/bin/node",
      checkImage,
      "--test",
      "--test-reporter=tap",
      `/candidate/${check.file}`,
    ],
    {
      encoding: "utf8",
      timeout: checkTimeoutMs,
      maxBuffer: checkOutputLimitBytes,
      windowsHide: true,
    },
  );
  if (result.error) {
    spawnSync("docker", ["rm", "--force", `agentic-pi-${invocationId}`], {
      timeout: checkTimeoutMs,
      windowsHide: true,
    });
    throw result.error;
  }
  const expected = {
    tests: check.tests,
    pass: check.tests,
    fail: 0,
    skipped: 0,
    cancelled: 0,
    todo: 0,
  };
  const summary = result.stdout.match(
    /(?:^|\r?\n)# tests (?<tests>\d+)\r?\n# suites \d+\r?\n# pass (?<pass>\d+)\r?\n# fail (?<fail>\d+)\r?\n# cancelled (?<cancelled>\d+)\r?\n# skipped (?<skipped>\d+)\r?\n# todo (?<todo>\d+)\r?\n# duration_ms \d+(?:\.\d+)?\r?\n?$/u,
  );
  const passed =
    result.status === 0 &&
    /^TAP version 13\r?\n/u.test(result.stdout) &&
    Object.entries(expected).every(([key, value]) => Number(summary?.groups?.[key]) === value);
  return {
    name: check.name,
    phase: check.phase,
    file: check.file,
    expectedTests: check.tests,
    image: checkImage,
    digest: candidateDigest,
    passed,
    exitCode: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}
