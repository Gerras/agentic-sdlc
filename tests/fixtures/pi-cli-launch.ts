import { spawn } from "node:child_process";
import type { TestContext } from "node:test";

const cliTimeoutMs = 120_000;

/** Shares process ownership, capture, admission markers and cleanup for actual qualification CLI launches. */
export function cliLauncher(
  context: TestContext,
  env: NodeJS.ProcessEnv,
  defaultState: string,
  cwd = process.cwd(),
) {
  /** Invokes the same ordinary start command or reopens a particular run in a fresh process. */
  return function launch(args: string[], killOnReview = false, stateDir = defaultState) {
    const child = spawn(
      process.execPath,
      ["--run", "start", "--", "--state-dir", stateDir, ...args],
      {
        cwd,
        env: killOnReview
          ? {
              ...env,
              NODE_OPTIONS: `${env.NODE_OPTIONS} --import=${new URL("./pi-kill-review.js", import.meta.url).href}`,
            }
          : env,
        timeout: cliTimeoutMs,
        windowsHide: true,
      },
    );
    let stdout = "";
    let stderr = "";
    let killed = false;
    const marker = Promise.withResolvers<{ runId: string; pid: number; repairTask: number }>();
    const admitted = Promise.withResolvers<{ runId: string; pid: number }>();
    const picker = Promise.withResolvers<void>();
    let identified: { runId: string; pid: number; repairTask: number } | undefined;
    let admittedIdentity: { runId: string; pid: number } | undefined;
    child.stdout.on("data", (data) => {
      stdout += String(data);
      if (stdout.includes("Up/down to select")) {
        picker.resolve();
      }
    });
    child.stderr.on("data", (data) => {
      stderr += String(data);
      const admission = /Run admitted ([0-9a-f-]+) PID (\d+)/u.exec(stderr);
      if (admission?.[1] && !admittedIdentity) {
        admittedIdentity = { runId: admission[1], pid: Number(admission[2]) };
        admitted.resolve(admittedIdentity);
      }
      const match = /(?:Review|Check repair) committed ([0-9a-f-]+) Repair (\d+) PID (\d+)/u.exec(
        stderr,
      );
      if (match?.[1] && !identified) {
        identified = { runId: match[1], repairTask: Number(match[2]), pid: Number(match[3]) };
        marker.resolve(identified);
        if (killOnReview) {
          killed = true;
        }
      }
    });
    const done = new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
      killed: boolean;
    }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve({ code, stdout, stderr, killed }));
    });
    context.after(() => {
      if (child.exitCode === null && child.signalCode === null) {
        const identity = identified ?? admittedIdentity;
        if (identity) {
          try {
            process.kill(identity.pid, "SIGKILL");
          } catch {
            /* Already exited. */
          }
        }
        child.kill("SIGKILL");
      }
    });
    return {
      done,
      marker: marker.promise,
      admitted: admitted.promise,
      picker: picker.promise,
      close: () => child.stdin.write("close\n"),
      input: (value: string) => child.stdin.write(value),
      endInput: (value: string) => child.stdin.end(value),
      display: () => stderr,
      disconnectDisplay: () => child.stderr.destroy(),
    };
  };
}
