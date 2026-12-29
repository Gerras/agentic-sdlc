import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Attempt } from "../../v2/attempt.js";
import { digest } from "../../v2/candidate.js";
import { CheckOutcome, checkResult, type NamedCheck } from "../../v2/check.js";
import { checkImage, checkProfile } from "../../v2/check-container.js";
import { checkArguments, ObservationKind } from "../../v2/check-observations.js";
import { reproducePatch } from "./pi-evidence.js";

/** Independently rebuilds from the exported patch and exercises the pinned profile using actual Docker. */
export function verifyExport(
  project: string,
  base: string,
  attempt: Attempt,
  checks: readonly NamedCheck[],
  destination: string,
  expectedFailure?: string,
) {
  reproducePatch(project, base, attempt, destination);
  const root = `${destination}-sealed-input`;
  cpSync(destination, root, {
    recursive: true,
    filter: (path) => path !== join(destination, ".git"),
  });
  assert.equal(digest(root), attempt.candidate.digest);
  if (!expectedFailure) {
    assert.ok(
      readFileSync(join(root, "src", "quantity.mjs"), "utf8").includes(
        'return quantity === undefined ? "" : String(quantity);',
      ),
    );
  }
  for (const check of checks) {
    const source = `source=${root}`;
    const mount = /[",]/u.test(source) ? `"${source.replaceAll('"', '""')}"` : source;
    const observed = spawnSync(
      "docker",
      [
        "run",
        "--rm",
        "--pull=never",
        "--network=none",
        "--ipc=none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=65534:65534",
        `--memory=${checkProfile.memoryBytes}`,
        `--memory-swap=${checkProfile.memoryBytes}`,
        `--pids-limit=${checkProfile.processLimit}`,
        "--cpus=1",
        "--mount",
        `type=bind,${mount},target=/candidate,readonly`,
        "--workdir=/candidate",
        "--entrypoint=/usr/local/bin/node",
        checkImage,
        ...checkArguments(check.file),
      ],
      {
        encoding: "utf8",
        timeout: checkProfile.timeoutMs,
        maxBuffer: checkProfile.outputLimitBytes,
      },
    );
    const failed = check.name === expectedFailure;
    assert.equal(observed.status, failed ? 1 : 0, observed.stderr || observed.stdout);
    assert.match(observed.stdout, /TAP version 13/u);
    const label = check.name === "quantity" ? "zero" : "blank";
    assert.ok(observed.stdout.includes(`${failed ? "not ok" : "ok"} 1 - ${label}`));
    const result = checkResult(attempt.candidate.digest, check, {
      stdout: observed.stdout,
      stderr: observed.stderr,
      status: observed.status,
    });
    assert.equal(result.outcome, failed ? CheckOutcome.AssertionFailed : CheckOutcome.Passed);
    const fileSummary = result.observations?.find(
      (event) => event.kind === ObservationKind.Summary && event.file !== null,
    );
    assert.ok(fileSummary?.kind === ObservationKind.Summary);
    assert.equal(fileSummary.counts.passed, failed ? 0 : 1);
  }
  assert.equal(digest(root), attempt.candidate.digest);
}
