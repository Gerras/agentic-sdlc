import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import {
  type DockerCommand,
  dockerMetadata,
  dockerRecord,
  QualificationError,
} from "./docker-check-command.ts";

export const checkTimeoutMs = 30_000;
const memoryLimitBytes = 256 * 1024 * 1024;
const scratchLimitBytes = 16 * 1024 * 1024;
const processLimit = 48;
const cpuLimit = 1;
const nanocpusPerCpu = 1_000_000_000;
const scratchOptions = `rw,noexec,nosuid,nodev,size=${scratchLimitBytes},mode=1777`;
const environment = [
  "NODE_VERSION=24.22.3",
  "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "YARN_VERSION=1.22.22",
];
const ownershipLabel = "io.agentic-sdlc.check-qualification";
export const containerIdPattern = /^[a-f0-9]{64}$/u;

/** Encodes the absolute bind source as one CSV field in Docker's read-only mount argument. */
function bind(source: string, destination: string) {
  if (!isAbsolute(source) || /[\r\n\0]/u.test(source)) {
    throw new QualificationError(
      "Docker qualification requires an absolute, unambiguous bind path",
    );
  }
  const field = `source=${source}`;
  const encoded = /[",]/u.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
  return `type=bind,${encoded},target=${destination},readonly`;
}

/** Builds the bounded container definition, retaining the container when Verify needs its exit state. */
export function checkArguments(
  image: string,
  name: string,
  owner: string,
  candidate: string,
  checks: string,
  probeFile: string,
  autoRemove = true,
) {
  return [
    "create",
    ...(autoRemove ? ["--rm"] : []),
    `--name=${name}`,
    `--label=${ownershipLabel}=${owner}`,
    "--pull=never",
    "--network=none",
    "--ipc=none",
    "--read-only",
    "--user=65534:65534",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    `--cpus=${cpuLimit}`,
    `--memory=${memoryLimitBytes}`,
    `--memory-swap=${memoryLimitBytes}`,
    `--pids-limit=${processLimit}`,
    `--tmpfs=/tmp:${scratchOptions}`,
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

/** Rejects a daemon that drops any required container limit during creation. */
function inspectResourceLimits(docker: DockerCommand, containerId: string) {
  const config: unknown = JSON.parse(
    dockerMetadata(
      docker(["container", "inspect", "--format", "{{json .HostConfig}}", containerId]),
      "inspect the check resource limits",
    ),
  );
  if (
    !dockerRecord(config) ||
    config.Memory !== memoryLimitBytes ||
    config.MemorySwap !== memoryLimitBytes ||
    config.NanoCpus !== cpuLimit * nanocpusPerCpu ||
    config.PidsLimit !== processLimit ||
    !dockerRecord(config.Tmpfs) ||
    Object.keys(config.Tmpfs).length !== 1 ||
    config.Tmpfs["/tmp"] !== scratchOptions
  ) {
    throw new QualificationError("Docker did not retain the qualified check resource limits");
  }
}

/** Checks the effective limits, environment and mounts before the test process may start. */
export function inspectProfile(docker: DockerCommand, containerId: string) {
  inspectResourceLimits(docker, containerId);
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
export function removeOwnedContainer(docker: DockerCommand, name: string, owner: string) {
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
