import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import type { TestContext } from "node:test";

const entry = resolve("dist/v2/command.js");
const commandTimeoutMs = 90_000;

/** Feeds the actual start or continuation prompts in the adopter, one operator action at a time. */
export function openCommand(
  t: TestContext,
  cwd: string,
  env: NodeJS.ProcessEnv,
  steps: [string, string | ((diagnostics: string) => string)][],
  args: string[] = [],
) {
  const child = spawn(process.execPath, [entry, "start", ...args], {
    cwd,
    windowsHide: true,
    timeout: commandTimeoutMs,
    env: {
      ...process.env,
      AGENTIC_SDLC_PI_PROFILE: "",
      AGENTIC_SDLC_PI_MODEL: "",
      ...env,
      NODE_OPTIONS: `--import=${new URL("./pi-progress-tty.js", import.meta.url).href}`,
      PI_TEST_STDIN_TTY: "1",
      PI_TEST_STDOUT_TTY: "1",
    },
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
  });
  let stdout = "";
  let stderr = "";
  let cursor = 0;
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
    const step = steps[0];
    if (step && stdout.slice(cursor).includes(step[0])) {
      cursor = stdout.length;
      steps.shift();
      const key = step[1];
      child.stdin.write(typeof key === "string" ? key : key(stderr));
    }
  });
  return once(child, "close").then(([code]) => ({ code, stdout, stderr, remaining: steps.length }));
}
