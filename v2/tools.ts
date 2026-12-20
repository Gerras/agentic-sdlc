import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
} from "@earendil-works/pi-coding-agent";
import { Operation } from "./worker-contract.js";

const worker = fileURLToPath(new URL("./worker.js", import.meta.url));
const workerContract = fileURLToPath(new URL("./worker-contract.js", import.meta.url));
const operationTimeoutMs = 10_000;
const operationOutputLimitBytes = 4 * 1024 * 1024;

/** Binds native Pi tools to an isolated candidate worker, with no inherited provider environment. */
export function candidateTools(
  root: string,
  scopes: readonly string[],
  protectedPaths: readonly string[],
) {
  /** Runs a file operation under Node's permission model; the worker enforces the narrower file grants. */
  function run(operation: Operation, path: string, input?: string) {
    const result = spawnSync(
      process.execPath,
      [
        "--permission",
        `--allow-fs-read=${worker}`,
        `--allow-fs-read=${workerContract}`,
        `--allow-fs-read=${root}`,
        ...(scopes.length === 0 ? [] : [`--allow-fs-write=${root}`]),
        worker,
        root,
        path,
        operation,
        JSON.stringify(scopes),
        JSON.stringify(protectedPaths),
      ],
      {
        input,
        timeout: operationTimeoutMs,
        maxBuffer: operationOutputLimitBytes,
        env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
        windowsHide: true,
      },
    );
    if (result.status !== 0 || result.error) {
      throw new Error(result.stderr?.toString() || "Candidate worker failed");
    }
    return result.stdout;
  }
  /** Reads the actual file from the candidate worker, never from the role's environment. */
  const readFile = async (path: string) => run(Operation.Read, path);
  const read = defineTool(
    createReadToolDefinition(root, {
      operations: {
        readFile,
        access: async (path) => {
          run(Operation.Access, path);
        },
        detectImageMimeType: async () => undefined,
      },
    }),
  );
  if (scopes.length === 0) {
    return [read];
  }
  /** Writes only after the worker has admitted the requested path. */
  const writeFile = async (path: string, content: string) => {
    run(Operation.Write, path, content);
  };
  return [
    read,
    defineTool(
      createEditToolDefinition(root, {
        operations: {
          readFile,
          writeFile,
          access: async (path) => {
            run(Operation.EditAccess, path);
          },
        },
      }),
    ),
    defineTool(
      createWriteToolDefinition(root, {
        operations: {
          writeFile,
          mkdir: async (path) => {
            run(Operation.Mkdir, path);
          },
        },
      }),
    ),
  ];
}
