import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { runFixtureCheck } from "../../src/runner/docker-fixture-check.js";
import { repairedCandidateCheck } from "../../src/runner/fixture-check.js";
import { baseSource, exportPath, sha256 } from "./run-implement.js";
import type { queueReview } from "./run-review.js";

/** Applies the exported patch to the pinned tree and runs the protected scenario checks. */
export async function reproducePatch(
  { fixture, git, revision }: Awaited<ReturnType<typeof queueReview>>,
  patchPath: string,
) {
  const clean = join(dirname(fixture.project), "clean patch fixture");
  git("clone", "--quiet", "--no-checkout", "--no-hardlinks", fixture.project, clean);
  git("-C", clean, "checkout", "--quiet", "--detach", revision);
  assert.equal(git("-C", clean, "status", "--porcelain"), "");
  const path = join(clean, exportPath);
  assert.equal(readFileSync(path, "utf8").replaceAll("\r\n", "\n"), baseSource);
  git("-C", clean, "apply", "--check", "--index", patchPath);
  git("-C", clean, "apply", "--index", patchPath);
  assert.equal(git("-C", clean, "diff", "--cached", "--name-only"), exportPath);
  const applied = readFileSync(path, "utf8").replaceAll("\r\n", "\n");

  const executable = process.env.SDLC_TEST_DOCKER_CLI;
  if (executable !== undefined) {
    assert.equal(
      await runFixtureCheck(
        { executable, context: process.env.SDLC_TEST_DOCKER_CONTEXT ?? "default" },
        {
          directory: fixture.stateDir,
          key: sha256(randomUUID()).slice("sha256:".length),
          ledgerId: randomUUID(),
        },
        applied,
        repairedCandidateCheck,
      ),
      true,
    );
  } else {
    const checkDirectory = join(dirname(clean), "patch reproduction checks");
    mkdirSync(checkDirectory);
    const file = join(checkDirectory, repairedCandidateCheck.file);
    writeFileSync(
      file,
      repairedCandidateCheck.source.replace(`/candidate/${exportPath}`, pathToFileURL(path).href),
    );
    const env = { ...process.env };
    // The nested runner must write its own TAP output to this process's pipe.
    delete env.NODE_TEST_CONTEXT;
    const output = execFileSync(process.execPath, ["--test", "--test-reporter=tap", file], {
      encoding: "utf8",
      env,
    });
    assert.match(output, /^# tests 2$/mu);
    assert.match(output, /^# pass 2$/mu);
    assert.match(output, /^# skipped 0$/mu);
  }
  return applied;
}
