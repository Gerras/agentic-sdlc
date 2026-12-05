import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { qualifyDockerCheck } from "../scripts/docker-check-profile.js";
import { type DockerReply, type RunDocker, runDocker } from "../src/runner/docker-check-command.js";

const endpoint = "unix:///var/run/docker.sock";
const id = "a".repeat(64);
const profile = {
  executable: process.execPath,
  context: "review",
  image: `sha256:${"b".repeat(64)}`,
};
const fixture = join(process.cwd(), "scripts", "fixtures", "docker-check-probe.mjs");
const environment = [
  "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "NODE_VERSION=24.22.3",
  "YARN_VERSION=1.22.22",
];
const privateMarker = "agentic-sdlc-private-check-qualification";
const resources = {
  Memory: 268_435_456,
  MemorySwap: 268_435_456,
  NanoCpus: 1_000_000_000,
  PidsLimit: 48,
  Tmpfs: { "/tmp": "rw,noexec,nosuid,nodev,size=16777216,mode=1777" },
};
const publicMarker = "agentic-sdlc-public-check-qualification";
const passingTap = `# ${publicMarker}\n# tests 6\n# pass 6\n# fail 0\n# skipped 0\n`;

/** Configures controlled Docker responses and observes create, start and removal. */
interface DockerFixture {
  create?: (args: readonly string[]) => DockerReply;
  environment?: string[];
  start?: DockerReply;
  ownedId?: string;
}

/** Returns an ordinary successful Docker reply with no error stream. */
function reply(stdout: string): DockerReply {
  return { stdout, stderr: "", succeeded: true };
}

/** Models the Docker boundary and requires matching name and label when recovering a create. */
function fakeDocker(fixture: DockerFixture = {}) {
  const started: string[] = [];
  const removed: string[] = [];
  let name: string | undefined;
  let label: string | undefined;
  const run: RunDocker = (executable, args, env) => {
    assert.equal(executable, profile.executable);
    if (args[0] === "--context") {
      assert.equal(args[1], profile.context);
      assert.equal(args[2], "context");
      return reply(endpoint);
    }
    const [configFlag, config, hostFlag, address, operation, subcommand, ...rest] = args;
    assert.equal(configFlag, "--config");
    assert.ok(config);
    assert.equal(readFileSync(join(config, "config.json"), "utf8"), "{}");
    assert.equal(hostFlag, "--host");
    assert.equal(address, endpoint);
    assert.ok(Object.keys(env).every((key) => key === "SystemRoot"));
    switch (operation) {
      case "version":
        return reply("29.4.1 29.4.1 linux/amd64");
      case "image":
        return reply(profile.image);
      case "create":
        name = args.find((arg) => arg.startsWith("--name="))?.slice("--name=".length);
        label = args.find((arg) => arg.startsWith("--label="))?.slice("--label=".length);
        assert.match(name ?? "", /^agentic-check-profile-[0-9a-f-]+$/u);
        assert.match(label ?? "", /^io\.agentic-sdlc\.check-qualification=[0-9a-f-]+$/u);
        return fixture.create?.(args) ?? reply(id);
      case "start":
        assert.deepEqual([subcommand, ...rest], ["--attach", id]);
        started.push(id);
        return fixture.start ?? reply(passingTap);
      case "container":
        if (subcommand === "inspect") {
          if (rest[1] === "{{json .HostConfig}}") {
            return reply(JSON.stringify(resources));
          }
          return reply(
            rest[1] === "{{json .Config.Env}}"
              ? JSON.stringify(fixture.environment ?? environment)
              : "true\nnone\nbind /candidate false\nbind /checks false",
          );
        }
        if (subcommand === "ls") {
          assert.deepEqual(rest, [
            "--all",
            "--no-trunc",
            "--filter",
            `name=^/${name}$`,
            "--filter",
            `label=${label}`,
            "--format",
            "{{.ID}}",
          ]);
          return reply(fixture.ownedId ?? "");
        }
        assert.equal(subcommand, "rm");
        assert.deepEqual(rest, ["--force", id]);
        removed.push(id);
        return reply(id);
      default:
        assert.fail(`Unexpected Docker operation ${operation}`);
    }
  };
  return { run, started, removed };
}

test("the qualifier keeps its config private and makes the two read-only fixtures public under umask 077", () => {
  const docker = fakeDocker({
    create(args) {
      assert.ok(args.includes("--ipc=none"));
      assert.ok(args.includes("--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=16777216,mode=1777"));
      const binds = args.filter((arg) => arg.startsWith("--mount="));
      assert.equal(binds.length, 2);
      for (const mount of binds) {
        const match = /^--mount=type=bind,source=(.+),target=\/(candidate|checks),readonly$/u.exec(
          mount,
        );
        const directory = match?.[1];
        const target = match?.[2];
        assert.ok(directory);
        const file = join(
          directory,
          target === "candidate" ? "public-marker.txt" : "docker-check-probe.mjs",
        );
        assert.ok(readFileSync(file, "utf8").length > 0);
        if (process.platform !== "win32") {
          const parent = dirname(directory);
          assert.equal(statSync(directory).mode & 0o777, 0o755);
          assert.equal(statSync(file).mode & 0o777, 0o644);
          assert.equal(statSync(parent).mode & 0o777, 0o700);
          assert.equal(statSync(join(parent, "private")).mode & 0o777, 0o700);
          assert.equal(statSync(join(parent, "private", "marker.txt")).mode & 0o777, 0o600);
        }
      }
      return reply(id);
    },
  });
  const previous = process.umask(0o077);
  try {
    assert.equal(qualifyDockerCheck(profile, fixture, docker.run).publicMarker, publicMarker);
    assert.deepEqual(docker.started, [id]);
  } finally {
    process.umask(previous);
  }
});

test("the effective Docker environment is checked before start and rejected without logging values", () => {
  const docker = fakeDocker({
    environment: [...environment, "HTTPS_PROXY=synthetic-proxy-value"],
    ownedId: id,
  });
  assert.throws(() => qualifyDockerCheck(profile, fixture, docker.run), {
    message: "The check container has an unexpected environment",
  });
  assert.deepEqual(docker.started, []);
  assert.deepEqual(docker.removed, [id]);
});

for (const stream of ["stdout", "stderr"] as const) {
  for (const succeeded of [true, false]) {
    test(`the qualifier catches a private marker on ${stream} with Docker success=${succeeded}`, () => {
      const start = { ...reply(passingTap), succeeded };
      start[stream] += privateMarker;
      const docker = fakeDocker({ start, ownedId: id });
      assert.throws(() => qualifyDockerCheck(profile, fixture, docker.run), {
        message: "The check emitted a private marker",
      });
      assert.deepEqual(docker.removed, [id]);
    });
  }
}

test("Docker captures both streams on a failed child exit and qualification reports a safe summary", () => {
  const result = runDocker(
    process.execPath,
    ["-e", "console.log('stdout payload'); console.error('stderr payload'); process.exitCode = 1;"],
    process.env,
  );
  assert.equal(result.succeeded, false);
  assert.equal(result.stdout.trim(), "stdout payload");
  assert.equal(result.stderr.trim(), "stderr payload");
  const docker = fakeDocker({ start: result, ownedId: id });
  assert.throws(() => qualifyDockerCheck(profile, fixture, docker.run), {
    message: "The Docker check failed or exceeded its execution bounds",
  });
});

test("the qualifier removes only the name-and-label match when Docker loses the create reply", () => {
  for (const ownedId of [id, ""]) {
    const docker = fakeDocker({
      create: () => ({ stdout: "", stderr: "lost reply", succeeded: false }),
      ownedId,
    });
    assert.throws(() => qualifyDockerCheck(profile, fixture, docker.run), {
      message: "Docker could not create the qualification container",
    });
    assert.deepEqual(docker.started, []);
    assert.deepEqual(docker.removed, ownedId ? [id] : []);
  }
});
