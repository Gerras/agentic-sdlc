import { test } from "node:test";
import { checkProfile } from "./fixtures/biome-profile.js";

const asyncDecisions = `
function persist(): Promise<void> {
  return Promise.resolve();
}

function mayDispatch(): Promise<boolean> {
  return Promise.resolve(true);
}

export function decide(): string {
  persist();
  if (mayDispatch()) {
    return "dispatch";
  }
  return "hold";
}
`;

const missingOutcome = `
export function route(decision: "accepted" | "blocked"): string {
  switch (decision) {
    case "accepted":
      return "dispatch";
    default:
      return "hold";
  }
}
`;

const consoleOutput = 'console.log("ready");';

test("routing and worker overrides retain the controller and adapter promise checks", (context) => {
  const promiseErrors = ["lint/nursery/noFloatingPromises", "lint/nursery/noMisusedPromises"];
  checkProfile(context, [
    {
      path: "src/controller/routing/stages/decision.ts",
      source: asyncDecisions,
      errors: promiseErrors,
    },
    {
      path: "src/adapters/worker-protocol/messages/decision.ts",
      source: asyncDecisions,
      errors: promiseErrors,
    },
    {
      path: "src/controller/routing/stages/outcome.ts",
      source: missingOutcome,
      errors: ["lint/nursery/useExhaustiveSwitchCases"],
    },
  ]);
});

test("worker stdout is reserved for protocol messages and the CLI can print", (context) => {
  checkProfile(context, [
    {
      path: "src/adapters/worker-protocol/messages/output.ts",
      source: consoleOutput,
      errors: ["lint/suspicious/noConsole"],
    },
    { path: "src/cli/output.ts", source: consoleOutput, errors: [] },
  ]);
});

test("the production profile requires constants for harness contract literals", (context) => {
  const wire = 'export const result = { kind: "succeeded" };';
  const forbidden = {
    object: wire,
    handoff: 'export const invocation = { nodeId: "review" };',
    quoted: 'export const item = { "status": "ready" };',
    computed: 'export const item = { ["role"]: "reviewer" };',
    conditional: 'export const item = { transition: result ? Outcome.Continue : "busy" };',
    fallback: 'export const item = { kind: reply.kind ?? "failed" };',
    fallbackAssignment: 'observation.status = observed ?? "pending";',
    nestedFallback: 'input.stage = (preferred || "review") || defaultStage;',
    reversedComparison: 'export const pending = "pending" !== input["dispatchStatus"];',
    comparison: "export const atIntake = input.initialStage === `observe-intake`;",
    destructured: 'const { status } = input; export const pending = status === "pending";',
    memberSwitch: 'switch (input?.kind) { case "failed": break; }',
    destructuredSwitch: 'const { stage } = input; switch (stage) { case "finished": break; }',
    memberType: 'export type Message = { readonly workflow: "delivery" | "release" };',
    alias: 'export type RolloutStatus = "watching" | "rolled_back";',
    assignment: 'input.stage = "ready";',
    declaration: 'export const command = "start";',
  };
  const permitted = [
    'const Outcome = { Pending: "pending", Ready: "ready" } as const;',
    'export const message = { status: Outcome.Pending, description: "pending" };',
    'export const fallback = { status: input.status ?? Outcome.Pending, label: label || "ready" };',
    'export type Result = { status: typeof Outcome.Ready; description: "ready" };',
    'export type Fields = Omit<Result, "status">;',
    'export type DisplaySize = "small" | "large";',
    'export const inputIsString = typeof input.status === "string";',
    'export const indirect = input[status] === "pending";',
    'switch (input.kind) { case Outcome.Ready: switch (text) { case "ready": break; } }',
  ].join("\n");
  checkProfile(context, [
    ...Object.entries(forbidden).map(([name, source]) => ({
      path: `src/controller/${name}.ts`,
      source,
      errors: ["plugin"],
    })),
    { path: "src/adapters/permitted.ts", source: permitted, errors: [] },
    { path: "tests/fixtures/wire.ts", source: wire, errors: [] },
  ]);
});

test("the production profile requires named values for numeric resource options", (context) => {
  const raw = "export const options = { timeout: 0 };";
  const forbidden = {
    buffer: "export const options = { maxBuffer: 64 * 1024 * 1024 };",
    literal: raw,
    quoted: 'export const options = { "highWaterMark": 1024 };',
    computed: 'export const options = { ["maxAttempts"]: (3 as number) };',
    template: "export const options = { [`maxRetries`]: -1 };",
    fallback: "export const options = { retries: config.retries ?? 4 };",
    conditional: "export const options = { retryDelayMs: fast ? FAST_DELAY_MS : 500 };",
    bytes: "export const options = { maxOutputBytes: (MEBIBYTES * BYTES_PER_MEBIBYTE) };",
    assignment: "options.timeoutMs = (1000 satisfies number);",
    computedAssignment: "options[`bufferLimitBytes`] = <number>8192;",
  };
  const permitted = [
    "const timeoutMs = 30 * 1000;",
    "const gitOutputLimitBytes = 64 * 1024 * 1024;",
    "const scaledTimeoutMs = config.timeoutMs * multiplier;",
    "export const options = { timeoutMs, maxBuffer: gitOutputLimitBytes, timeout: scaledTimeoutMs };",
    "options.maxAttempts = DEFAULT_MAX_ATTEMPTS;",
    "options.highWaterMark = config.highWaterMark;",
    "options[computedKey] = 512;",
    "export const metrics = { elapsedMs: 10, processedBytes: 2 ** 12, total: 4 * 1024 };",
  ].join("\n");
  checkProfile(context, [
    ...Object.entries(forbidden).map(([name, source]) => ({
      path: `src/controller/${name}.ts`,
      source,
      errors: ["plugin"],
    })),
    { path: "src/adapters/permitted.ts", source: permitted, errors: [] },
    { path: "tests/fixtures/resource-options.ts", source: raw, errors: [] },
  ]);
});
