import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { isRecord } from "../../src/controller/intake/openspec.js";
import { resumeRun } from "./run-cli.js";
import { queueImplement, runCli } from "./run-implement.js";

const substitute = new URL("./verify-check-loader.js", import.meta.url).href;

/** Selects the live Docker profile when requested, or a deterministic check for failure tests. */
export function checkFlags(forcedContext?: string) {
  const live = forcedContext === undefined && process.env.SDLC_TEST_DOCKER_CLI;
  return live
    ? {
        command: [
          "resume",
          "--docker-cli",
          live,
          "--docker-context",
          process.env.SDLC_TEST_DOCKER_CONTEXT ?? "default",
        ],
        preload: [],
      }
    : {
        command: [
          "resume",
          "--docker-cli",
          process.execPath,
          "--docker-context",
          forcedContext ?? "fixture-pass",
        ],
        preload: ["--import", substitute],
      };
}

/** Commits the existing fixture stages through the CLI, leaving the Verify invocation pending. */
export async function queueVerify(t: TestContext, name: string, stateDirectoryName?: string) {
  const { fixture, started } = await queueImplement(
    t,
    name,
    stateDirectoryName === undefined ? {} : { stateDirectoryName },
  );
  const { transition } = await resumeRun(fixture, started.runId);
  assert.equal(transition, "committed");
  return { fixture, runId: started.runId };
}

/** Runs the normal Verify CLI with an injected Docker condition or historical runner upgrade. */
export function resumeWithFault(
  { fixture, runId }: Awaited<ReturnType<typeof queueVerify>>,
  fault: string,
) {
  const preload = new URL(`./verify-docker-preload.js?fault=${fault}`, import.meta.url).href;
  const command = ["resume"];
  if (fault !== "upgrade") {
    command.push(
      "--docker-cli",
      process.env.SDLC_TEST_DOCKER_CLI ?? process.execPath,
      "--docker-context",
      process.env.SDLC_TEST_DOCKER_CONTEXT ?? "default",
    );
  }
  return runCli(fixture, runId, command, ["--import", preload]);
}

/** Reads the normal JSON receipt after a successful CLI resume. */
export function returnedReceipt(response: ReturnType<typeof resumeWithFault>) {
  assert.equal(response.status, 0, response.stderr);
  const result: unknown = JSON.parse(response.stdout);
  assert.ok(isRecord(result));
  return result;
}

/** Lists only the private staging paths owned by Verify. */
export function stagingPaths(directory: string) {
  return readdirSync(directory)
    .filter((name) => name.startsWith("agentic-fixture-verify-"))
    .map((name) => join(directory, name));
}
