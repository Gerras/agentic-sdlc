import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";
import {
  dockerMetadata,
  isolatedDocker,
  localDockerEndpoint,
  runDocker,
} from "../src/runner/docker-check-command.js";

export const checkOutputLimitBytes = 1024 * 1024;
const executableName = process.platform === "win32" ? "docker.exe" : "docker";
export const checkOwnerLabel = "io.agentic-sdlc.pi-check";

/** Identifies the local daemon and actual executable used for a named check. */
export interface DockerIdentity {
  executable: string;
  endpoint: string;
  daemonId: string;
  version: string;
}

/** Resolves the operator's local Docker context and pins its endpoint before issuing a check. */
export function dockerIdentity(directory: string): DockerIdentity {
  const executable = (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((directory) => join(directory, executableName))
    .find((path) => existsSync(path));
  if (!executable) {
    throw new Error("A local Docker executable is required");
  }
  const binary = realpathSync(executable);
  const context = dockerMetadata(
    runDocker(binary, ["context", "show"], process.env),
    "select local context",
  );
  const address = { executable: binary, endpoint: localDockerEndpoint(runDocker, binary, context) };
  const docker = openDocker(directory, address);
  return {
    ...address,
    daemonId: daemonId(docker),
    version: dockerMetadata(
      docker.command(["version", "--format", "{{.Client.Version}} {{.Server.Version}}"]),
      "record Docker versions",
    ),
  };
}

/** Opens only the recorded local Docker endpoint, using an empty supervisor-owned CLI configuration. */
function openDocker(directory: string, identity: Pick<DockerIdentity, "executable" | "endpoint">) {
  const config = join(directory, "docker-config");
  mkdirSync(config, { recursive: true });
  return isolatedDocker(
    runDocker,
    identity.executable,
    identity.endpoint,
    config,
    checkOutputLimitBytes,
  );
}

/** Reads the daemon's stable native identity before admitting or reconciling work. */
function daemonId(docker: ReturnType<typeof openDocker>) {
  const id = dockerMetadata(
    docker.command(["info", "--format", "{{.ID}}"]),
    "identify Docker daemon",
  );
  if (!id) {
    throw new Error("Docker daemon did not return an identity");
  }
  return id;
}

/** Rejects a changed daemon before any container is queried or altered. */
export function checkDocker(directory: string, identity: DockerIdentity) {
  const docker = openDocker(directory, identity);
  if (daemonId(docker) !== identity.daemonId) {
    throw new Error("Check Docker daemon changed");
  }
  return docker;
}

/** Identifies the precise owned name and admission label of a durable invocation. */
export function containerName(id: string) {
  return `agentic-pi-${id}`;
}

/** Locates the exact prior check, failing closed on a name collision or ownership mismatch. */
export function ownedContainer(docker: ReturnType<typeof checkDocker>, id: string, owner: string) {
  const name = containerName(id);
  const listed = dockerMetadata(
    docker.command([
      "container",
      "ls",
      "--all",
      "--no-trunc",
      "--filter",
      `name=^/${name}$`,
      "--format",
      "{{.ID}}",
    ]),
    "locate the prior check",
  );
  if (!listed) {
    return undefined;
  }
  if (!/^[a-f0-9]{64}$/u.test(listed)) {
    throw new Error("Invalid check container identity");
  }
  const actual = dockerMetadata(
    docker.command([
      "container",
      "inspect",
      "--format",
      `{{index .Config.Labels "${checkOwnerLabel}"}}`,
      listed,
    ]),
    "inspect check ownership",
  );
  if (actual !== owner) {
    throw new Error("Check container ownership mismatch");
  }
  return listed;
}

/** Stops and removes only a positively identified prior process and confirms its absence. */
export function reconcileCheck(
  docker: ReturnType<typeof checkDocker>,
  id: string,
  owner: string,
  expectedContainer?: string,
) {
  const container = ownedContainer(docker, id, owner);
  if (container && expectedContainer && container !== expectedContainer) {
    throw new Error("Prior check container identity changed");
  }
  if (!container && expectedContainer) {
    const remaining = dockerMetadata(
      docker.command([
        "container",
        "ls",
        "--all",
        "--no-trunc",
        "--filter",
        `id=${expectedContainer}`,
        "--format",
        "{{.ID}}",
      ]),
      "locate recorded check process",
    );
    if (remaining) {
      throw new Error("Recorded check container was renamed");
    }
  }
  if (container) {
    dockerMetadata(
      docker.command(["container", "rm", "--force", container]),
      "reconcile the prior check",
    );
    if (ownedContainer(docker, id, owner)) {
      throw new Error("Prior check process still exists");
    }
  }
  return container ?? null;
}
