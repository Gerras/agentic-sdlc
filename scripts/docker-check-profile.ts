import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import {
  type DockerCommand,
  dockerMetadata,
  isolatedDocker,
  localDockerEndpoint,
  QualificationError,
  type RunDocker,
  runDocker,
} from "./docker-check-command.ts";
import { prepareFixtures, probeEvidence, probeFile } from "./docker-check-fixtures.ts";

const checkTimeoutMs = 30_000;
const memoryLimitBytes = 256 * 1024 * 1024;
const scratchLimitBytes = 16 * 1024 * 1024;
const processLimit = 48;
const environment = [
  "NODE_VERSION=24.22.3",
  "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "YARN_VERSION=1.22.22",
];
const ownershipLabel = "io.agentic-sdlc.check-qualification";
const containerIdPattern = /^[a-f0-9]{64}$/u;

/** Names the local Docker executable, context and immutable image for the qualification. */
export type QualificationTarget = { executable: string; context: string; image: string };

/** Builds a read-only bind spec without allowing a host path to alter Docker's mount fields. */
function bind(source: string, destination: string) {
  if (!isAbsolute(source) || /[",\r\n\0]/u.test(source)) {
    throw new QualificationError(
      "Docker qualification requires an absolute, unambiguous bind path",
    );
  }
  return `type=bind,source=${source},target=${destination},readonly`;
}

/** Starts from an immutable image with only the fixture binds and bounded writable scratch. */
function checkArguments(
  image: string,
  name: string,
  owner: string,
  candidate: string,
  checks: string,
) {
  return [
    "create",
    "--rm",
    `--name=${name}`,
    `--label=${ownershipLabel}=${owner}`,
    "--pull=never",
    "--network=none",
    "--ipc=none",
    "--read-only",
    "--user=65534:65534",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--cpus=1",
    `--memory=${memoryLimitBytes}`,
    `--memory-swap=${memoryLimitBytes}`,
    `--pids-limit=${processLimit}`,
    `--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=${scratchLimitBytes},mode=1777`,
    `--mount=${bind(candidate, "/candidate")}`,
    `--mount=${bind(checks, "/checks")}`,
    "--workdir=/candidate",
    "--entrypoint=/usr/local/bin/node",
    image,
    "--test",
    "--test-reporter=tap",
    `/checks/${probeFile}`,
  ];
}

/** Checks the effective environment and filesystem before the test process is allowed to start. */
function inspectProfile(docker: DockerCommand, containerId: string) {
  const env: unknown = JSON.parse(
    dockerMetadata(
      docker(["container", "inspect", "--format", "{{json .Config.Env}}", containerId]),
      "inspect the check environment",
    ),
  );
  if (
    !Array.isArray(env) ||
    env.length !== environment.length ||
    !environment.every((value) => env.includes(value))
  ) {
    throw new QualificationError("The check container has an unexpected environment");
  }
  const [readOnlyRoot, ipc, ...mounts] = dockerMetadata(
    docker([
      "container",
      "inspect",
      "--format",
      "{{.HostConfig.ReadonlyRootfs}}\n{{.HostConfig.IpcMode}}\n{{range .Mounts}}{{println .Type .Destination .RW}}{{end}}",
      containerId,
    ]),
    "inspect the check filesystem",
  ).split(/\r?\n/u);
  assert.equal(readOnlyRoot, "true");
  assert.equal(ipc, "none");
  assert.deepEqual(mounts.sort(), ["bind /candidate false", "bind /checks false"]);
  return mounts;
}

/** Recovers a lost create reply using both ownership filters and removes only the matched ID. */
function removeOwnedContainer(docker: DockerCommand, name: string, owner: string) {
  const id = dockerMetadata(
    docker([
      "container",
      "ls",
      "--all",
      "--no-trunc",
      "--filter",
      `name=^/${name}$`,
      "--filter",
      `label=${ownershipLabel}=${owner}`,
      "--format",
      "{{.ID}}",
    ]),
    "locate the qualification container for cleanup",
  );
  if (id === "") {
    return;
  }
  if (!containerIdPattern.test(id)) {
    throw new QualificationError("Docker returned an invalid qualification container ID");
  }
  const removal = docker(["container", "rm", "--force", id]);
  // A running check may exit and auto-remove between list and remove.
  if (!removal.succeeded && !removal.stderr.includes(`No such container: ${id}`)) {
    throw new QualificationError("Docker could not remove the qualification container");
  }
}

/** Runs the fixed probe with a private Docker config and cleans up any accepted create. */
export function qualifyDockerCheck(
  target: QualificationTarget,
  fixture: string,
  run: RunDocker = runDocker,
) {
  const endpoint = localDockerEndpoint(run, target.executable, target.context);
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, "agentic-check-profile-"));
  try {
    const inputs = prepareFixtures(root, fixture);
    const docker = isolatedDocker(run, target.executable, endpoint, inputs.config);
    const engine = dockerMetadata(
      docker([
        "version",
        "--format",
        "{{.Client.Version}} {{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}",
      ]),
      "identify the local engine",
    );
    if (
      !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)? \d+\.\d+\.\d+(?:[-+][\w.-]+)? linux\/[\w-]+$/u.test(engine)
    ) {
      throw new QualificationError("The check profile requires local Linux containers");
    }
    assert.equal(
      dockerMetadata(
        docker(["image", "inspect", "--format", "{{.Id}}", target.image]),
        "inspect the local image",
      ),
      target.image,
    );

    const name = `agentic-check-profile-${randomUUID()}`;
    const owner = randomUUID();
    const args = checkArguments(target.image, name, owner, inputs.candidate, inputs.checks);
    try {
      const id = dockerMetadata(docker(args), "create the qualification container");
      assert.match(id, containerIdPattern);
      const mounts = inspectProfile(docker, id);
      const probes = probeEvidence(
        docker(["start", "--attach", id], checkTimeoutMs),
        inputs.privateFile,
        inputs.publicPath,
      );
      return { engine, image: target.image, mounts, ...probes };
    } finally {
      removeOwnedContainer(docker, name, owner);
    }
  } finally {
    // Only the directory created by this invocation is eligible for recursive cleanup.
    const actual = realpathSync(root);
    assert.match(relative(parent, actual), /^agentic-check-profile-[^/\\]+$/u);
    rmSync(actual, { recursive: true, force: true });
  }
}
