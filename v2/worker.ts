import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Operation } from "./worker-contract.js";

/** Normalizes grant paths for the candidate filesystem's case and separator rules. */
function canonical(path: string) {
  const normalized = path.replaceAll("\\", "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** Tests whether a path is inside a repo-relative grant, including the grant itself. */
function within(path: string, grant: string) {
  const normalized = canonical(grant);
  return normalized === "." || path === normalized || path.startsWith(`${normalized}/`);
}

/** Validates the requested path and existing ancestor chain before any file operation. */
function admitted(
  root: string,
  path: string,
  scopes: string[],
  protectedPaths: string[],
  operation: string,
  readScope: string[] | undefined,
) {
  if (!lstatSync(root).isDirectory() || canonical(realpathSync(root)) !== canonical(root)) {
    throw new Error("Candidate root is not a regular directory");
  }
  const rel = relative(root, resolve(path));
  const name = canonical(rel);
  const parts = name.split("/").filter(Boolean);
  if (
    isAbsolute(rel) ||
    (process.platform !== "win32" && rel.includes("\\")) ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    parts.includes(".git") ||
    parts.some((part) => part.includes(":") || /[. ]$/u.test(part))
  ) {
    throw new Error("Path outside candidate");
  }
  const writing = operation !== Operation.Read && operation !== Operation.Access;
  const directory = operation === Operation.Mkdir;
  if (!writing && readScope && !readScope.some((scope) => name === canonical(scope))) {
    throw new Error("Path outside approved read scope");
  }
  if (
    writing &&
    (protectedPaths.some((grant) => within(name, grant)) ||
      parts.some((part) => part === ".gitattributes" || part === ".gitignore") ||
      !scopes.some(
        (scope) =>
          within(name, scope) || (directory && (name === "" || within(canonical(scope), name))),
      ))
  ) {
    throw new Error("Path outside approved write scope");
  }

  let current = root;
  for (const part of rel.split(sep).filter(Boolean)) {
    current = resolve(current, part);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (
      entry &&
      ((!entry.isDirectory() && !entry.isFile()) ||
        entry.isSymbolicLink() ||
        (entry.isFile() && entry.nlink !== 1) ||
        canonical(realpathSync(current)) !== canonical(current))
    ) {
      throw new Error("Candidate contains a non-regular or aliased path");
    }
  }
  return resolve(root, rel);
}

/** Decodes the trusted supervisor's list of grants passed as a single argument. */
function grants(input: string) {
  const value: unknown = JSON.parse(input);
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string")) {
    throw new Error("Invalid worker grants");
  }
  return value;
}

/** Executes one file operation using only the worker's candidate permissions and stdin payload. */
function main() {
  const [root, path, operation, scopes, protectedPaths, readScope] = process.argv.slice(2);
  if (!root || !path || !operation || !scopes || !protectedPaths) {
    throw new Error("Invalid worker request");
  }
  const target = admitted(
    root,
    path,
    grants(scopes),
    grants(protectedPaths),
    operation,
    readScope && readScope !== "null" ? grants(readScope) : undefined,
  );
  switch (operation) {
    case Operation.Read:
      process.stdout.write(readFileSync(target));
      break;
    case Operation.Access:
      // Match Pi's exact existence probe before it can consider a fallback path.
      accessSync(target, constants.F_OK);
      if (!lstatSync(target).isFile()) {
        throw new Error("Expected a regular candidate file");
      }
      break;
    case Operation.EditAccess:
      if (!lstatSync(target).isFile()) {
        throw new Error("Expected a regular candidate file");
      }
      break;
    case Operation.WriteAccess: {
      const entry = lstatSync(target, { throwIfNoEntry: false });
      if (entry && !entry.isFile()) {
        throw new Error("Expected a regular candidate file");
      }
      break;
    }
    case Operation.Write:
      if (!lstatSync(dirname(target)).isDirectory()) {
        throw new Error("Expected candidate parent directory");
      }
      writeFileSync(target, readFileSync(0));
      break;
    case Operation.Mkdir:
      mkdirSync(target, { recursive: true });
      break;
    default:
      throw new Error("Unknown worker operation");
  }
}
try {
  main();
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
