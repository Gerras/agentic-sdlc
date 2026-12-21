import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { change, fixture } from "./pi-project.js";
import { controlledProvider, type ProviderHook } from "./pi-provider.js";
import type { Report } from "./pi-recovery.js";
import type { ProviderMode } from "./pi-script-input.js";

const cliTimeoutMs = 120_000;
const largeToolLines = 1_400;

/** Runs the ordinary CLI against a counting endpoint and captures native run identity. */
export async function budgetProject(
  context: TestContext,
  options: {
    mode?: ProviderMode;
    hook?: ProviderHook;
    large?: boolean;
    alternate?: boolean;
    overrideModel?: string;
  } = {},
) {
  const mode = options.mode ?? "approve";
  const target = fixture(context, mode);
  const provider = await controlledProvider(mode, undefined, options.hook);
  context.after(provider.close);
  const alternate = options.alternate ? await controlledProvider() : undefined;
  if (alternate) {
    context.after(alternate.close);
  }
  const model = {
    id: "controlled",
    name: "Controlled",
    contextWindow: 8192,
    maxTokens: 1024,
    ...(options.overrideModel ? { samplingParams: { model: options.overrideModel } } : {}),
  };
  writeFileSync(
    join(target.profile, "models.json"),
    JSON.stringify({
      providers: {
        qualification: {
          baseUrl: provider.url,
          api: "openai-completions",
          apiKey: "synthetic-key",
          models: [model],
        },
        ...(alternate
          ? {
              alternate: {
                baseUrl: alternate.url,
                api: "openai-completions",
                apiKey: "synthetic-key",
                models: [model],
              },
            }
          : {}),
      },
    }),
  );
  let revision = target.base;
  if (options.large) {
    // Native read returns text near its 50 KB limit; the repeated word sequence exceeds the model window.
    appendFileSync(
      join(target.project, "src/quantity.mjs"),
      `\n/* large tool result ${(`${" word".repeat(10)}\n`).repeat(largeToolLines)} */\n`,
    );
    execFileSync("git", ["add", "."], { cwd: target.project });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "-qm",
        "large input",
      ],
      { cwd: target.project },
    );
    revision = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: target.project,
      encoding: "utf8",
    }).trim();
  }
  const env = {
    ...process.env,
    AGENTIC_SDLC_PI_PROFILE: target.profile,
    AGENTIC_SDLC_PI_MODEL: "qualification/controlled",
    NODE_OPTIONS: `--import=${new URL("./pi-disable.js", import.meta.url).href}`,
  };
  /** Launches a fresh process with the actual package start command and optional explicit close channel. */
  function launch(args: string[]) {
    const child = spawn(
      process.execPath,
      ["--run", "start", "--", "--state-dir", target.state, ...args],
      {
        cwd: process.cwd(),
        env,
        timeout: cliTimeoutMs,
        windowsHide: true,
      },
    );
    let stdout = "";
    let stderr = "";
    const admitted = Promise.withResolvers<{ runId: string; pid: number }>();
    let identity: { runId: string; pid: number } | undefined;
    child.stdout.on("data", (value) => {
      stdout += String(value);
    });
    child.stderr.on("data", (value) => {
      stderr += String(value);
      const match = /Run admitted ([0-9a-f-]+) PID (\d+)/u.exec(stderr);
      if (match?.[1] && !identity) {
        identity = { runId: match[1], pid: Number(match[2]) };
        admitted.resolve(identity);
      }
    });
    const done = new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve({ code, stdout, stderr }));
      },
    );
    context.after(() => {
      if (child.exitCode === null && child.signalCode === null) {
        if (identity) {
          try {
            process.kill(identity.pid, "SIGKILL");
          } catch {
            /* exited */
          }
        }
        child.kill("SIGKILL");
      }
    });
    return { done, admitted: admitted.promise, close: () => child.stdin.write("close\n") };
  }
  /** Opens the admitted run with a fixed maximum submission count. */
  function start(limit: number, closeOnInput = false) {
    return launch([
      "--project",
      target.project,
      "--change",
      change,
      "--revision",
      revision,
      "--max-submissions",
      String(limit),
      ...(closeOnInput ? ["--close-on-input"] : []),
    ]);
  }
  /** Reopens the same UUID without replacing its persisted maximum. */
  function resume(runId: string, decision?: string) {
    return launch(["--resume", runId, ...(decision ? ["--decision", decision] : [])]);
  }
  context.after(() => {
    assert.deepEqual(provider.errors, []);
    assert.deepEqual(alternate?.errors ?? [], []);
  });
  return { target, provider, alternate, start, resume };
}

/** Parses the production report and asserts the endpoint send IDs match the durable receipts. */
export function assertCounted(report: Report, sendIds: readonly (string | undefined)[]) {
  assert.ok(sendIds.every((id) => typeof id === "string" && id.length > 0));
  assert.equal(new Set(sendIds).size, sendIds.length);
  const submitted = report.budget.reservations.filter((item) => item.status !== "released");
  assert.deepEqual(
    submitted.map((item) => item.sendId),
    sendIds,
  );
  assert.equal(report.budget.held + report.budget.settled, sendIds.length);
  assert.equal(report.budget.remaining, report.budget.maximumSubmissions - sendIds.length);
}
