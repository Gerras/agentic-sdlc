import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { bytesPerMebibyte } from "../bytes.js";
import { hasCode } from "../intake/paths.js";

const exec = promisify(execFile);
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

export async function readGit(project: string, args: string[]): Promise<Buffer> {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !name.toUpperCase().startsWith("GIT_"),
  );
  // Windows can prefer a program in the target cwd when the executable name is unqualified.
  const { stdout } = await exec(
    await gitExecutable(project),
    ["-c", "core.fsmonitor=false", ...args],
    {
      cwd: project,
      env: {
        ...Object.fromEntries(inherited),
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
      encoding: "buffer",
      maxBuffer: gitOutputLimitBytes,
      windowsHide: true,
    },
  );
  return stdout;
}

export async function readGitText(project: string, args: string[]): Promise<string> {
  return gitTextDecoder.decode(await readGit(project, args));
}
