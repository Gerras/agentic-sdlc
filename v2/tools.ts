import { spawnSync } from "node:child_process";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
} from "@earendil-works/pi-coding-agent";
import { discoveryFind } from "./discovery.js";
import { Operation } from "./worker-contract.js";

const worker = fileURLToPath(new URL("./worker.js", import.meta.url));
const workerContract = fileURLToPath(new URL("./worker-contract.js", import.meta.url));
const operationTimeoutMs = 10_000;
const operationOutputLimitBytes = 4 * 1024 * 1024;

/** Binds Pi tools to the scoped worker, admitting mutations through the current writer grant. */
export function candidateTools(
  root: string,
  scopes: readonly string[],
  protectedPaths: readonly string[],
  grantWrite?: () => Promise<void>,
  readScope?: readonly string[],
  observeWrite?: (path: string) => Promise<void>,
  discover = false,
) {
  /** Runs a file operation under Node's permission model; the worker enforces the narrower file grants. */
  function run(operation: Operation, path: string, input?: string) {
    // Send only the exact approved file to the worker, even in a large repository.
    const name = relative(root, path).replaceAll("\\", "/");
    if (readScope && !readScope.includes(name)) {
      throw new Error("File is outside the read grant");
    }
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
        JSON.stringify(readScope ? [name] : null),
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
      throw new Error(
        readScope
          ? "Candidate file operation denied or failed"
          : result.stderr?.toString() || "Candidate worker failed",
      );
    }
    return result.stdout;
  }
  /**
   * Admits the native tool's exact path in the worker before Pi can probe it.
   * Reject ambiguous argument normalization and preserve the admitted candidate root.
   */
  async function preflight(toolName: string, input: unknown) {
    if (discover && toolName === "find" && input && typeof input === "object") {
      if ("path" in input && input.path !== ".") {
        throw new Error("Search from the project root");
      }
      return ".";
    }
    if (
      !input ||
      typeof input !== "object" ||
      !("path" in input) ||
      typeof input.path !== "string"
    ) {
      throw new Error("Expected a candidate file path");
    }
    const path = input.path;
    if (readScope && !readScope.includes(path.replaceAll("\\", "/").replace(/^\.\//u, ""))) {
      throw new Error("Candidate path is outside the approved read scope");
    }
    const absolute = resolve(root, path);
    const candidatePath = relative(root, absolute);
    const normalized = candidatePath.replaceAll("\\", "/");
    const unicodeSpaces = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/u;
    if (
      path.startsWith("@") ||
      path.startsWith("~") ||
      path.startsWith("file:") ||
      isAbsolute(candidatePath) ||
      normalized === ".." ||
      normalized.startsWith("../") ||
      (process.platform !== "win32" && candidatePath.includes("\\")) ||
      normalized
        .split("/")
        .some((part) => part.includes(":") || part === ".git" || /[. ]$/u.test(part)) ||
      (process.platform === "win32" && path.startsWith("/")) ||
      unicodeSpaces.test(candidatePath)
    ) {
      throw new Error("Path outside candidate or ambiguous Pi path normalization");
    }
    if (observeWrite && (toolName === "edit" || toolName === "write")) {
      await observeWrite(normalized);
    }
    switch (toolName) {
      case "read":
        run(Operation.Access, absolute);
        break;
      case "edit":
        run(Operation.EditAccess, absolute);
        break;
      case "write":
        run(Operation.WriteAccess, absolute);
        break;
      default:
        throw new Error("Unexpected candidate tool");
    }
    // A fixed relative path preserves the root through Pi's argument normalization.
    // Exact read existence has already been confirmed. The granted file tools cannot delete paths.
    input.path = `.${sep}${candidatePath}`;
    return normalized;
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
    const tools = discover && readScope ? [read, discoveryFind(root, readScope)] : [read];
    return { tools, preflight };
  }
  /** Writes only after the worker has admitted the requested path. */
  const writeFile = async (path: string, content: string) => {
    await grantWrite?.();
    run(Operation.Write, path, content);
  };
  return {
    preflight,
    tools: [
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
              await grantWrite?.();
              run(Operation.Mkdir, path);
            },
          },
        }),
      ),
    ],
  };
}
