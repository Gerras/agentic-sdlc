import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { hasCode } from "../intake/paths.js";

export const runDatabaseFilename = "runs.sqlite";

const startAdmissionSqliteBusyTimeoutMs = 0;
const startAdmissionWaitLimitMs = 60_000;
const startAdmissionPollIntervalMs = 50;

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

function assertOutsideProject(directory: string, project: string) {
  const path = relative(project, directory);
  if (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
    throw new Error("Select a harness state directory outside the target project");
  }
}

// New-change intake publishes a directory before the run transaction can commit.
// A separate SQLite writer lock serializes that preparation across CLI processes.
// The OS releases it on exit. Existing run reads and dispatches use the run database.
export async function admitStart<T>(directory: string, prepare: () => Promise<T>): Promise<T> {
  // Poll asynchronously so the SQLite busy handler does not block the event loop.
  const gate = new DatabaseSync(join(directory, "start-admission.sqlite"), {
    timeout: startAdmissionSqliteBusyTimeoutMs,
  });
  try {
    const deadline = Date.now() + startAdmissionWaitLimitMs;
    for (;;) {
      try {
        gate.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if (!(error instanceof Error && "errcode" in error && error.errcode === 5)) {
          throw error;
        }
        if (Date.now() >= deadline) {
          throw new Error("Another start is still preparing inputs. Replay this request key.", {
            cause: error,
          });
        }
        await setTimeout(startAdmissionPollIntervalMs);
      }
    }
    return await prepare();
  } finally {
    gate.close();
  }
}
