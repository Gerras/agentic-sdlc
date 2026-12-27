import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { TestContext } from "node:test";

export const change = "fix-export";
export const stockSchema = "schema: spec-driven\n";

/** Gives each test a disposable project with spaces in its canonical path. */
export function createProject(context: TestContext) {
  const fixture = mkdtempSync(join(tmpdir(), "agentic-sdlc-intake-"));
  // An early intake rejection can briefly leave Git holding the project cwd on Windows.
  context.after(() => rm(fixture, { recursive: true, force: true, maxRetries: 5 }));
  const project = join(fixture, "project with spaces");
  mkdirSync(project);
  return realpathSync(project);
}

/** Writes a test tree relative to the requested root, creating directories as needed. */
export function writeFixture(root: string, files: Readonly<Record<string, string>>) {
  for (const [path, content] of Object.entries(files)) {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  }
}

/** Captures every path and file byte to detect unexpected writes during intake. */
export function snapshot(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return {
        path: relative(root, path),
        contents: entry.isFile() ? readFileSync(path) : null,
      };
    })
    .sort((left, right) => left.path.localeCompare(right.path));
}
