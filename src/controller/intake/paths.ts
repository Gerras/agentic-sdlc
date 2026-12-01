import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";

const archiveDirectory = "archive";

export function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export function isCapabilitySegment(value: string): boolean {
  return (
    value.length > 0 && !value.startsWith(".") && !/[\\/:]/u.test(value) && !value.includes("\0")
  );
}

export function isActiveChangeId(value: string): boolean {
  return isCapabilitySegment(value) && value.toLowerCase() !== archiveDirectory;
}

/** Both inputs are absolute. The root is the canonical directory selected for this operation. */
export async function containedExisting(root: string, path: string): Promise<string> {
  const actual = await realpath(path);
  const fromRoot = relative(root, actual);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error(`Path is outside the selected root: ${path}`);
  }
  return actual;
}

export async function readOptionalText(root: string, path: string): Promise<string | undefined> {
  try {
    return await readFile(await containedExisting(root, path), "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  }
}
