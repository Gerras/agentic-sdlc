import {
  type AttachedCheck,
  type DockerCommand,
  dockerMetadata,
  dockerRecord,
  QualificationError,
} from "./docker-check-command.js";
import { observedFixturePass } from "./fixture-check.js";

const dockerExited = "exited";
const dockerUnsetTime = "0001-01-01T00:00:00Z";
const completedTap =
  /(?:^|\r?\n)# tests \d+\r?\n# suites \d+\r?\n# pass \d+\r?\n# fail \d+\r?\n# cancelled \d+\r?\n# skipped \d+\r?\n# todo \d+\r?\n# duration_ms \d+(?:\.\d+)?\r?\n?$/u;

/** Requires a confirmed Docker exit and the named fixture's complete, passing test count. */
export function observedCheckPass(
  docker: DockerCommand,
  id: string,
  reply: AttachedCheck,
  tests: number,
) {
  const state: unknown = JSON.parse(
    dockerMetadata(
      docker(["container", "inspect", "--format", "{{json .State}}", id]),
      "reconcile the check container exit",
    ),
  );
  if (
    !dockerRecord(state) ||
    state.Status !== dockerExited ||
    state.ExitCode !== reply.exitCode ||
    state.Error !== "" ||
    typeof state.StartedAt !== "string" ||
    state.StartedAt === dockerUnsetTime ||
    !Number.isFinite(Date.parse(state.StartedAt)) ||
    !/^TAP version 13\r?\n/u.test(reply.stdout) ||
    !completedTap.test(reply.stdout)
  ) {
    throw new QualificationError("Docker did not establish a completed Verify check");
  }
  return reply.exitCode === 0 && observedFixturePass(reply.stdout, tests);
}
