import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const metadataTimeoutMs = 10_000;
const maxOutputBytes = 256 * 1024;
const exec = promisify(execFile);

/** Captures both Docker streams for validation before any diagnostics are published. */
export type DockerReply = { stdout: string; stderr: string; succeeded: boolean };

/** Invokes the local Docker CLI with an explicit set of child environment values. */
export type RunDocker = (
  executable: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs?: number,
) => DockerReply;

/** Reports a qualification failure with a launcher-owned message safe to print. */
export class QualificationError extends Error {}

/** Narrows Docker JSON and child process errors before their fields are inspected. */
export function dockerRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Carries bounded TAP, optional stderr and the observed CLI exit code for daemon reconciliation. */
export type AttachedCheck = {
  readonly stdout: string;
  readonly stderr?: string;
  readonly exitCode: number;
};

/** Bounds the CLI and captures both streams even on timeout, overflow or a failed exit. */
export const runDocker: RunDocker = (executable, args, env, timeoutMs = metadataTimeoutMs) => {
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
    maxBuffer: maxOutputBytes,
    windowsHide: true,
    env,
  });
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    succeeded: result.error === undefined && result.status === 0,
  };
};

/** Names a qualification command against one resolved daemon and private CLI configuration. */
export type DockerCommand = (args: readonly string[], timeoutMs?: number) => DockerReply;

/** Returns metadata from a successful Docker operation or reports its safe operation label. */
export function dockerMetadata(reply: DockerReply, operation: string) {
  if (!reply.succeeded) {
    throw new QualificationError(`Docker could not ${operation}`);
  }
  return reply.stdout.trim();
}

/** Resolves the named local socket once using the operator's read-only context lookup. */
export function localDockerEndpoint(run: RunDocker, executable: string, context: string) {
  const endpoint = dockerMetadata(
    run(
      executable,
      [
        "--context",
        context,
        "context",
        "inspect",
        context,
        "--format",
        "{{.Endpoints.docker.Host}}",
      ],
      process.env,
    ),
    "resolve the selected context",
  );
  if (!/^(?:npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)[^\r\n\0]+$/u.test(endpoint)) {
    throw new QualificationError("Select a local Docker socket");
  }
  return endpoint;
}

/** Binds qualification to a resolved socket, private CLI config and bounded attached output. */
export function isolatedDocker(
  run: RunDocker,
  executable: string,
  endpoint: string,
  configDir: string,
  attachedOutputLimitBytes = maxOutputBytes,
) {
  // The absolute executable needs no PATH. Windows may need SystemRoot to start the process.
  const env =
    process.platform === "win32" && process.env.SystemRoot
      ? { SystemRoot: process.env.SystemRoot }
      : {};
  const flags = ["--config", configDir, "--host", endpoint];
  return {
    command: (args: readonly string[], timeoutMs?: number) =>
      run(executable, [...flags, ...args], env, timeoutMs),
    /** Captures a reported exit, returns on cancellation and flags an unobserved exit as unavailable. */
    async attach(
      containerId: string,
      timeoutMs: number,
      signal?: AbortSignal,
    ): Promise<AttachedCheck | undefined> {
      try {
        const output = await exec(executable, [...flags, "start", "--attach", containerId], {
          encoding: "utf8",
          timeout: timeoutMs,
          maxBuffer: attachedOutputLimitBytes,
          windowsHide: true,
          ...(signal === undefined ? {} : { signal }),
          // Match the environment of create and inspect.
          env,
        });
        return { stdout: output.stdout, stderr: output.stderr, exitCode: 0 };
      } catch (error) {
        if (signal?.aborted) {
          return undefined;
        }
        if (
          dockerRecord(error) &&
          typeof error.code === "number" &&
          typeof error.stdout === "string"
        ) {
          return {
            stdout: error.stdout,
            ...(typeof error.stderr === "string" ? { stderr: error.stderr } : {}),
            exitCode: error.code,
          };
        }
        throw new QualificationError("Docker check exit could not be observed");
      }
    },
  };
}
