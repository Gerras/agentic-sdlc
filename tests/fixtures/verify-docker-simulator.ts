import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isolatedDocker as connect,
  type DockerCommand,
  type DockerReply,
  localDockerEndpoint as discover,
} from "../../src/runner/docker-check-command.js";

export {
  dockerMetadata,
  QualificationError,
  runDocker,
} from "../../src/runner/docker-check-command.js";

const fault = new URL(import.meta.url).searchParams.get("fault");
const live = process.env.SDLC_TEST_DOCKER_CLI !== undefined;
const id = "a".repeat(64);
const resources = {
  Memory: 268_435_456,
  MemorySwap: 268_435_456,
  NanoCpus: 1_000_000_000,
  PidsLimit: 48,
  Tmpfs: { "/tmp": "rw,noexec,nosuid,nodev,size=16777216,mode=1777" },
};
const pass =
  "TAP version 13\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1\n";
const fail = pass.replace("# pass 1\n# fail 0", "# pass 0\n# fail 1");

/** Resolves the real context or a synthetic alternate socket for reconciliation tests. */
export const localDockerEndpoint: typeof discover = (...args) => {
  if (fault === "offline-context" || fault === "different-socket") {
    return "unix:///run/agentic-test-offline-docker.sock";
  }
  return live ? discover(...args) : "unix:///var/run/docker.sock";
};

/** Supplies Docker metadata with the same streams and exit convention as the real binary. */
function reply(stdout: string): DockerReply {
  return { stdout, stderr: "", succeeded: true };
}

/** Reproduces daemon or transport faults while leaving the production Verify runner active. */
export const isolatedDocker: typeof connect = (...args) => {
  const actual = live ? connect(...args) : undefined;
  let created = false;
  let exitCode: number | undefined;
  const simulated: DockerCommand = (args) => {
    switch (args[0]) {
      case "version":
        return reply("29.4.1 29.4.1 linux/amd64");
      case "create":
        assert.ok(!args.includes("--rm"));
        created = true;
        return reply(id);
      case "container":
        switch (args[1]) {
          case "ls":
            return reply(created ? id : "");
          case "rm":
            created = false;
            return reply(id);
          case "inspect":
            switch (args[3]) {
              case "{{json .HostConfig}}":
                return reply(JSON.stringify(resources));
              case "{{json .Config.Env}}":
                return reply(
                  JSON.stringify([
                    "NODE_VERSION=24.22.3",
                    "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                    "YARN_VERSION=1.22.22",
                  ]),
                );
              case "{{json .State}}":
                return reply(
                  JSON.stringify({
                    Status: exitCode === undefined ? "created" : "exited",
                    ExitCode: exitCode ?? 0,
                    StartedAt:
                      exitCode === undefined ? "0001-01-01T00:00:00Z" : "2026-12-04T00:00:00Z",
                    Error: "",
                  }),
                );
              default:
                return reply("true\nnone\nbind /candidate false\nbind /checks false");
            }
          default:
            return assert.fail("Unexpected Docker container command");
        }
      default:
        return assert.fail("Unexpected Docker command");
    }
  };
  return {
    /** Simulates a lost launcher or a daemon that silently discards a requested cap. */
    command(args, timeout) {
      if (fault === "offline-context") {
        assert.deepEqual(args.slice(0, 2), ["container", "ls"]);
        return { stdout: "", stderr: "local socket unavailable", succeeded: false };
      }
      if (args[0] === "create") {
        if (fault === "comma-state") {
          for (const directory of ["candidate", "checks"]) {
            assert.ok(
              args.some(
                (argument) =>
                  argument.startsWith('--mount=type=bind,"source=') &&
                  argument.includes("state, archive") &&
                  argument.endsWith(`${directory}",target=/${directory},readonly`),
              ),
            );
          }
        }
        if (fault === "interrupt") {
          process.exit(74);
        }
        if (fault === "recover") {
          const bind = args.find((arg) => arg.endsWith(",target=/candidate,readonly"));
          const candidate = bind?.match(
            /^--mount=type=bind,source=(.+),target=\/candidate,readonly$/u,
          )?.[1];
          assert.ok(candidate);
          assert.equal(existsSync(join(candidate, "stale-marker.txt")), false);
        }
        if (fault === "completed-failure" && actual !== undefined) {
          const checks = args.find((arg) => arg.endsWith(",target=/checks,readonly"));
          const directory = checks?.match(
            /^--mount=type=bind,source=(.+),target=\/checks,readonly$/u,
          )?.[1];
          assert.ok(directory);
          writeFileSync(
            join(directory, "export-zero.test.mjs"),
            `
            import { test } from "node:test";
            import assert from "node:assert/strict";
            test("synthetic check failure", () => assert.fail("failing control"));
          `,
          );
        }
      }
      if (args[3] === "{{json .HostConfig}}" && fault === "missing-pids") {
        return reply(JSON.stringify({ ...resources, PidsLimit: null }));
      }
      if (args[3] === "{{json .HostConfig}}" && fault === "missing-memory") {
        return reply(JSON.stringify({ ...resources, Memory: 0, MemorySwap: -1 }));
      }
      return actual ? actual.command(args, timeout) : simulated(args, timeout);
    },
    /** Simulates a rejected start before Docker can launch Node or returns a completed check. */
    attach(containerId, timeoutMs, signal) {
      assert.ok(!fault?.startsWith("missing-"), "a container with dropped limits must never start");
      if (fault === "startup-refusal") {
        return Promise.resolve({ stdout: "", exitCode: 1 });
      }
      if (actual !== undefined) {
        return actual.attach(containerId, timeoutMs, signal);
      }
      exitCode = fault === "completed-failure" ? 1 : 0;
      return Promise.resolve({ stdout: exitCode === 0 ? pass : fail, exitCode });
    },
  };
};
