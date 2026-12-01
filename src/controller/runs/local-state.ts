import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { hasCode } from "../intake/paths.js";

export const runDatabaseFilename = "runs.sqlite";

const gateBusyTimeoutMs = 0;
const gateWaitLimitMs = 60_000;
const gatePollIntervalMs = 50;

export function stateDirectory(configured?: string, project?: string) {
  const local =
    process.platform === "win32"
      ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
      : process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  const directory = resolveDestination(resolve(configured ?? join(local, "agentic-sdlc", "state")));
  if (project) {
    assertOutsideProject(directory, project);
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const actual = realpathSync(directory);
  if (project) {
    assertOutsideProject(actual, project);
  }
  return actual;
}

function resolveDestination(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const parent = dirname(path);
    if (!hasCode(error, "ENOENT") || parent === path) {
      throw error;
    }
    return join(resolveDestination(parent), basename(path));
  }
}

export function runDatabasePath(directory: string, project?: string): string {
  const filename = join(directory, runDatabaseFilename);
  // An existing dangling link must fail before SQLite can create its missing destination.
  const path = lstatSync(filename, { throwIfNoEntry: false }) ? realpathSync(filename) : filename;
  if (project !== undefined) {
    assertOutsideProject(dirname(path), project);
  }
  return path;
}

export function assertOutsideProject(directory: string, project: string) {
  const path = relative(resolveDestination(resolve(project)), directory);
  if (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
    throw new Error("Select a harness state directory outside the target project");
  }
}

// New-change intake publishes a directory before the run transaction can commit.
// A separate SQLite writer lock serializes that preparation across CLI processes.
// The OS releases it on exit. Existing run reads and dispatches use the run database.
export function admitStart<T>(directory: string, prepare: () => Promise<T>): Promise<T> {
  return withSqliteGate(
    join(directory, "start-admission.sqlite"),
    "Another start is still preparing inputs. Replay this request key.",
    prepare,
  );
}

export async function withSqliteGate<T>(
  path: string,
  busyMessage: string,
  prepare: () => T | Promise<T>,
): Promise<T> {
  const gate = new DatabaseSync(path, { timeout: gateBusyTimeoutMs });
  try {
    const deadline = Date.now() + gateWaitLimitMs;
    for (;;) {
      try {
        gate.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if (!(error instanceof Error && "errcode" in error && error.errcode === 5)) {
          throw error;
        }
        if (Date.now() >= deadline) {
          throw new Error(busyMessage, {
            cause: error,
          });
        }
        await setTimeout(gatePollIntervalMs);
      }
    }
    return await prepare();
  } finally {
    gate.close();
  }
}
