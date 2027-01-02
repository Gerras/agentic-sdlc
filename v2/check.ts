import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import { readRiskPolicy } from "../src/controller/policy/risk.js";
import { observedAssertionFailures, observeTestRunner } from "./check-observations.js";
import type { DraftProbe } from "./check-probe.js";
import { observedProbe } from "./check-probe-runner.js";
import { taskRisk } from "./risk.js";

export const CheckPhase = { PreReview: "pre-review", Acceptance: "acceptance" } as const;
/** Determines when a required check first executes in the delivery loop. */
export type CheckPhase = (typeof CheckPhase)[keyof typeof CheckPhase];
export const CheckOutcome = {
  Passed: "passed",
  AssertionFailed: "assertion_failed",
  Inconclusive: "inconclusive",
} as const;

/** One approved Node test file and the exact number of independently expected tests. */
export interface NamedCheck {
  name: string;
  file: string;
  tests: number;
  phase: CheckPhase;
  /** Present only for a reviewed literal probe supplied by the controller. */
  probe?: DraftProbe;
  probeDigest?: string;
}

/** Resolves each mapped check once for the committed change and its selected tasks. */
export function readTaskProfiles(specRoot: string, tasks: readonly ReadyIntakeTask[]) {
  const data: unknown = JSON.parse(readFileSync(join(specRoot, "harness.json"), "utf8"));
  if (!data || typeof data !== "object" || !("checkProfiles" in data)) {
    throw new Error("harness.json must declare checkProfiles");
  }
  const policy = readRiskPolicy("riskPolicy" in data ? data.riskPolicy : undefined);
  const profiles = data.checkProfiles;
  const names = new Set(tasks.flatMap((item) => item.checks));
  const mapped = new Map([...names].map((name) => [name, namedCheck(profiles, name)]));
  const protectedChecks = [...new Set([...mapped.values()].map((check) => check.file))];
  return (task: ReadyIntakeTask) => {
    const checks = task.checks.map((name) => {
      const check = mapped.get(name);
      if (!check) {
        throw new Error("Selected check is outside the mapped change");
      }
      return check;
    });
    return { risk: taskRisk(policy, task), checks, protectedChecks };
  };
}

/** Resolves a mapped check from the same profile used for risk admission. */
function namedCheck(profiles: unknown, name: string): NamedCheck {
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

/** Binds the observed native completions, summaries, TAP and process exit to the sealed input. */
export function checkResult(
  candidateDigest: string,
  check: NamedCheck,
  result: { stdout: string; stderr: string; status: number },
) {
  const observations = observeTestRunner(result.stderr);
  const matches =
    check.probe === undefined || observedProbe(check.probe, check.probeDigest, observations);
  const failures = matches
    ? observedAssertionFailures(observations, check.file, check.tests)
    : undefined;
  const expected = {
    tests: check.tests,
    pass: check.tests - (failures ?? 0),
    fail: failures,
    skipped: 0,
    cancelled: 0,
    todo: 0,
  };
  const summary = result.stdout.match(
    /(?:^|\r?\n)# tests (?<tests>\d+)\r?\n# suites \d+\r?\n# pass (?<pass>\d+)\r?\n# fail (?<fail>\d+)\r?\n# cancelled (?<cancelled>\d+)\r?\n# skipped (?<skipped>\d+)\r?\n# todo (?<todo>\d+)\r?\n# duration_ms \d+(?:\.\d+)?\r?\n?$/u,
  );
  let outcome: (typeof CheckOutcome)[keyof typeof CheckOutcome] = CheckOutcome.Inconclusive;
  if (
    failures !== undefined &&
    result.status === (failures === 0 ? 0 : 1) &&
    /^TAP version 13\r?\n/u.test(result.stdout) &&
    Object.entries(expected).every(([key, value]) => Number(summary?.groups?.[key]) === value)
  ) {
    outcome = failures === 0 ? CheckOutcome.Passed : CheckOutcome.AssertionFailed;
  }
  return {
    name: check.name,
    phase: check.phase,
    file: check.file,
    expectedTests: check.tests,
    digest: candidateDigest,
    outcome,
    passed: outcome === CheckOutcome.Passed,
    exitCode: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    observations,
  };
}
