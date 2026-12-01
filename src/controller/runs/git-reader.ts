import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import type { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { bytesPerMebibyte } from "../bytes.js";
import { hasCode } from "../intake/paths.js";

const gitOutputLimitBytes = 64 * bytesPerMebibyte;
const gitTextDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const gitExecutableName = process.platform === "win32" ? "git.exe" : "git";
let cachedGit: { project: string; searchPath: string; executable: Promise<string> } | undefined;

async function locateGit(project: string, searchPath: string): Promise<string> {
  for (const directory of searchPath.split(delimiter)) {
    if (!isAbsolute(directory)) {
      continue;
    }
    try {
      const executable = await realpath(join(directory, gitExecutableName));
      const fromProject = relative(project, executable);
      const outside = isAbsolute(fromProject) || fromProject.startsWith(`..${sep}`);
      if (outside && (await stat(executable)).isFile()) {
        await access(executable, constants.X_OK);
        return executable;
      }
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].some((code) => hasCode(error, code))) {
        throw error;
      }
    }
  }
  throw Object.assign(new Error("No Git executable found on the host PATH outside the project"), {
    code: "ENOENT",
  });
}

function gitExecutable(project: string): Promise<string> {
  const searchPath = process.env.PATH ?? "";
  if (cachedGit?.project !== project || cachedGit.searchPath !== searchPath) {
    cachedGit = { project, searchPath, executable: locateGit(project, searchPath) };
  }
  return cachedGit.executable;
}

function gitOptions(project: string) {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !name.toUpperCase().startsWith("GIT_"),
  );
  return {
    cwd: project,
    env: {
      ...Object.fromEntries(inherited),
      GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_NO_LAZY_FETCH: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
    windowsHide: true,
  };
}

async function readGit(project: string, args: string[], input?: string): Promise<Buffer> {
  // Windows can prefer a program in the target cwd when the executable name is unqualified.
  const executable = await gitExecutable(project);
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      ["-c", "core.fsmonitor=false", ...args],
      { ...gitOptions(project), encoding: "buffer", maxBuffer: gitOutputLimitBytes },
      (error, stdout) => {
        if (error) {
          reject(error);
        } else {
          resolve(stdout);
        }
      },
    );
    child.stdin?.on("error", reject).end(input);
  });
}

export async function readGitText(
  project: string,
  args: string[],
  input?: string,
): Promise<string> {
  return gitTextDecoder.decode(await readGit(project, args, input));
}

export async function consumeGitBlob<T>(
  project: string,
  object: string,
  consume: (stream: Readable) => Promise<T>,
): Promise<T> {
  const child = spawn(
    await gitExecutable(project),
    ["-c", "core.fsmonitor=false", "cat-file", "blob", object],
    { ...gitOptions(project), stdio: ["ignore", "pipe", "ignore"] },
  );
  const completed = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Could not read Git blob ${object}: ${signal ?? code}`));
      }
    });
  });
  try {
    const [result] = await Promise.all([consume(child.stdout), completed]);
    return result;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
  }
}

export async function digestGitBlob(project: string, object: string): Promise<string> {
  return consumeGitBlob(project, object, async (stream) => {
    const digest = createHash("sha256");
    for await (const bytes of stream) {
      digest.update(bytes);
    }
    return `sha256:${digest.digest("hex")}`;
  });
}

export async function readGitBlobText(project: string, object: string): Promise<string> {
  // OpenSpec task normalization parses a complete document at both intake and observation.
  return gitTextDecoder.decode(await consumeGitBlob(project, object, buffer));
}
