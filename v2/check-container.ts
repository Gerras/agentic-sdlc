import { dockerMetadata, dockerRecord } from "../src/runner/docker-check-command.js";
import {
  type checkDocker,
  checkOutputLimitBytes,
  checkOwnerLabel,
  containerName,
  ownedContainer,
} from "./check-docker.js";
import { checkArguments, checkReporter } from "./check-observations.js";
export const checkImage =
  "node@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f";
const memoryBytes = 256 * 1024 * 1024;
const nanoCpus = 1_000_000_000;
const processLimit = 48;
const checkTimeoutMs = 60_000;
const expectedEnvironment = [
  "NODE_VERSION=24.23.0",
  "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "YARN_VERSION=1.22.22",
];

/** The check configuration whose identity must survive launch and recovery. */
export const checkProfile = {
  image: checkImage,
  network: "none",
  ipc: "none",
  readOnly: true,
  user: "65534:65534",
  memoryBytes,
  nanoCpus,
  processLimit,
  timeoutMs: checkTimeoutMs,
  outputLimitBytes: checkOutputLimitBytes,
  reporter: checkReporter,
  environment: expectedEnvironment,
  mount: "/candidate:ro",
  capDrop: ["ALL"],
  securityOpt: ["no-new-privileges"],
} as const;

/** Creates an isolated, retained check process with the exact sealed source bind. */
export function createCheck(
  docker: ReturnType<typeof checkDocker>,
  id: string,
  owner: string,
  root: string,
  file: string,
) {
  const source = `source=${root}`;
  const mountSource = /[",]/u.test(source) ? `"${source.replaceAll('"', '""')}"` : source;
  const container = dockerMetadata(
    docker.command([
      "create",
      "--name",
      containerName(id),
      "--label",
      `${checkOwnerLabel}=${owner}`,
      "--pull=never",
      "--network=none",
      "--ipc=none",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user=65534:65534",
      `--memory=${memoryBytes}`,
      `--memory-swap=${memoryBytes}`,
      `--pids-limit=${processLimit}`,
      "--cpus=1",
      "--mount",
      `type=bind,${mountSource},target=/candidate,readonly`,
      "--workdir=/candidate",
      "--entrypoint=/usr/local/bin/node",
      checkImage,
      ...checkArguments(file),
    ]),
    "create the isolated check",
  );
  if (container !== ownedContainer(docker, id, owner)) {
    throw new Error("Check create returned another container");
  }
  return container;
}

/** Validates and records the effective daemon configuration before executing candidate code. */
export function inspectCheck(
  docker: ReturnType<typeof checkDocker>,
  container: string,
  root: string,
  file: string,
) {
  const object: unknown = JSON.parse(
    dockerMetadata(
      docker.command(["container", "inspect", "--format", "{{json .}}", container]),
      "inspect the check profile",
    ),
  );
  if (!dockerRecord(object) || !dockerRecord(object.HostConfig) || !dockerRecord(object.Config)) {
    throw new Error("Missing check profile");
  }
  const { HostConfig: host, Config: config, Mounts: mounts } = object;
  const image = dockerMetadata(
    docker.command(["image", "inspect", "--format", "{{.Id}}", checkImage]),
    "inspect pinned check image",
  );
  const env = config.Env;
  if (
    object.Image !== image ||
    host.NetworkMode !== "none" ||
    host.IpcMode !== "none" ||
    host.ReadonlyRootfs !== true ||
    host.Privileged !== false ||
    host.Memory !== memoryBytes ||
    host.MemorySwap !== memoryBytes ||
    host.NanoCpus !== nanoCpus ||
    host.PidsLimit !== processLimit ||
    JSON.stringify(host.CapDrop) !== '["ALL"]' ||
    JSON.stringify(host.SecurityOpt) !== '["no-new-privileges"]' ||
    config.User !== "65534:65534" ||
    config.WorkingDir !== "/candidate" ||
    JSON.stringify(config.Entrypoint) !== '["/usr/local/bin/node"]' ||
    JSON.stringify(config.Cmd) !== JSON.stringify(checkArguments(file)) ||
    !Array.isArray(env) ||
    env.length !== expectedEnvironment.length ||
    !expectedEnvironment.every((entry) => env.includes(entry)) ||
    !Array.isArray(mounts) ||
    mounts.length !== 1 ||
    !dockerRecord(mounts[0]) ||
    mounts[0].Type !== "bind" ||
    mounts[0].Destination !== "/candidate" ||
    mounts[0].Source !== root ||
    mounts[0].RW !== false
  ) {
    throw new Error("Docker did not retain the required isolated check profile");
  }
  return {
    ...checkProfile,
    imageId: image,
  };
}

/** Awaits the actual check and requires matching daemon exit state before publishing its output. */
export async function executeCheck(
  docker: ReturnType<typeof checkDocker>,
  container: string,
  signal: AbortSignal,
) {
  const reply = await docker.attach(container, checkTimeoutMs, signal);
  signal.throwIfAborted();
  const state: unknown = JSON.parse(
    dockerMetadata(
      docker.command(["container", "inspect", "--format", "{{json .State}}", container]),
      "observe the check exit",
    ),
  );
  if (
    !reply ||
    !dockerRecord(state) ||
    state.Status !== "exited" ||
    state.ExitCode !== reply.exitCode ||
    state.Error !== "" ||
    state.OOMKilled !== false
  ) {
    throw new Error("Docker could not establish the check exit");
  }
  return { stdout: reply.stdout, stderr: reply.stderr ?? "", status: reply.exitCode };
}
