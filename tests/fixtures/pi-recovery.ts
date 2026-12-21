import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { start } from "../../v2/start.js";
import { change, fixture } from "./pi-project.js";
import { controlledProvider } from "./pi-provider.js";
import type { ProviderMode } from "./pi-script-input.js";

const cliTimeoutMs = 120_000;
const eventTimeoutMs = 90_000;

/** The production CLI wire report, validated at the specific assertions that consume it. */
export type Report = Awaited<ReturnType<typeof start>>;

/** Decodes a report emitted by the actual CLI. */
export function reportOf(stdout: string): Report {
  const result: unknown = JSON.parse(stdout);
  assert.ok(result && typeof result === "object" && "runId" in result && "attempts" in result);
  return result as Report;
}

/** Opens the controlled model endpoint and an isolated adopting repository. */
export async function recoveryProject(
  context: TestContext,
  mode: ProviderMode = "durable-repair",
  hook?: (body: string) => Promise<void> | void,
  options?: {
    preload?: URL;
    env?: NodeJS.ProcessEnv;
    closeOnInput?: boolean;
    maximumSubmissions?: number;
  },
) {
  const target = fixture(context, mode);
  const provider = await controlledProvider(mode, undefined, hook);
  context.after(provider.close);
  writeFileSync(
    join(target.profile, "models.json"),
    JSON.stringify({
      providers: {
        qualification: {
          baseUrl: provider.url,
          api: "openai-completions",
          apiKey: "synthetic-key",
          models: [{ id: "controlled", name: "Controlled", contextWindow: 8192, maxTokens: 1024 }],
        },
      },
    }),
  );
  const env = {
    ...process.env,
    ...options?.env,
    AGENTIC_SDLC_PI_PROFILE: target.profile,
    AGENTIC_SDLC_PI_MODEL: "qualification/controlled",
    NODE_OPTIONS: `--import=${new URL("./pi-disable.js", import.meta.url).href}${options?.preload ? ` --import=${options.preload.href}` : ""}`,
  };
  /** Invokes the same ordinary start command or reopens a particular run in a fresh process. */
  function launch(args: string[], killOnReview = false, stateDir = target.state) {
    const child = spawn(
      process.execPath,
      ["--run", "start", "--", "--state-dir", stateDir, ...args],
      {
        cwd: process.cwd(),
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
    let identified: { runId: string; pid: number; repairTask: number } | undefined;
    let admittedIdentity: { runId: string; pid: number } | undefined;
    child.stdout.on("data", (data) => {
      stdout += String(data);
    });
    child.stderr.on("data", (data) => {
      stderr += String(data);
      const admission = /Run admitted ([0-9a-f-]+) PID (\d+)/u.exec(stderr);
      if (admission?.[1] && !admittedIdentity) {
        admittedIdentity = { runId: admission[1], pid: Number(admission[2]) };
        admitted.resolve(admittedIdentity);
      }
      const match = /Review committed ([0-9a-f-]+) Repair (\d+) PID (\d+)/u.exec(stderr);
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
      close: () => child.stdin.write("close\n"),
    };
  }
  /** Starts the approved committed task with optional operator repair approval. */
  function startRun(approval = false, killOnReview = false, stateDir = target.state) {
    return launch(
      [
        "--project",
        target.project,
        "--change",
        change,
        "--revision",
        target.base,
        ...(approval ? ["--await-repair-approval"] : []),
        ...(options?.closeOnInput ? ["--close-on-input"] : []),
        ...(options?.maximumSubmissions === undefined
          ? []
          : ["--max-submissions", String(options.maximumSubmissions)]),
      ],
      killOnReview,
      stateDir,
    );
  }
  /** Resumes a selected run and optionally delivers its scoped token. */
  function resume(runId: string, token?: string, stateDir = target.state) {
    return launch(
      ["--resume", runId, ...(token === undefined ? [] : ["--decision", token])],
      false,
      stateDir,
    );
  }
  context.after(() => {
    assert.deepEqual(provider.errors, []);
  });
  return { target, provider, startRun, resume };
}

/** Bounds waits for externally observable process and provider events. */
export async function event<T>(promise: Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(eventTimeoutMs);
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(new Error("Timed out awaiting process effect"));
        signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally {
    if (abort) {
      signal.removeEventListener("abort", abort);
    }
  }
}

/** Counts the real native repair edit results observed at the provider endpoint. */
export function repairFollowup(body: string) {
  return (
    body.includes("Repair this reviewed candidate") && body.includes('"tool_call_id":"repair_edit"')
  );
}

/** Counts the deliberately non-idempotent marker in the actual candidate source. */
export function editCount(root: string) {
  return (
    readFileSync(join(root, "src/quantity.mjs"), "utf8").split("/* repair-effect */").length - 1
  );
}

/** Delivers a real pending write to the old worker grant, testing its effect across generations. */
export function retiredWrite(oldRoot: string, target: string, contents: string) {
  const worker = join(process.cwd(), "dist", "v2", "worker.js");
  const contract = join(process.cwd(), "dist", "v2", "worker-contract.js");
  return spawnSync(
    process.execPath,
    [
      "--permission",
      `--allow-fs-read=${worker}`,
      `--allow-fs-read=${contract}`,
      `--allow-fs-read=${oldRoot}`,
      `--allow-fs-write=${oldRoot}`,
      worker,
      oldRoot,
      target,
      "write",
      JSON.stringify(["src/quantity.mjs"]),
      JSON.stringify([]),
    ],
    { input: contents, timeout: cliTimeoutMs, windowsHide: true },
  );
}
