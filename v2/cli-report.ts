import type { Context } from "@earendil-works/chord/context";
import { chatGPTHint } from "./chatgpt.js";
import { hostedHint } from "./hosted-provider.js";
import { pilotReport } from "./pilot-report.js";
import { withProgress } from "./progress.js";
import { safeLabel } from "./progress-activity.js";
import { interactiveReport } from "./progress-view.js";
import type { start } from "./start.js";
import { RunStatus } from "./workflow-state.js";

/** Owns the optional CLI view and machine output around the caller's delivery action. */
export async function deliveryCommand(
  action: (context: Context) => ReturnType<typeof start>,
  subscription: boolean,
  releaseInput?: () => void,
) {
  const result = await withProgress(action);
  releaseInput?.();
  console.log(JSON.stringify(deliveryOutput(result, subscription), null, 2));
  if (result.status !== RunStatus.Accepted && result.status !== RunStatus.Planned) {
    process.exitCode = 1;
  }
}

/** Selects the safe interactive summary while preserving the redirected machine-output contract. */
function deliveryOutput(value: Awaited<ReturnType<typeof start>>, subscription: boolean) {
  if (!("budget" in value)) {
    return process.stdout.isTTY ? { ...value, change: safeLabel(value.change) } : value;
  }
  if (process.stdout.isTTY) {
    return interactiveReport(value);
  }
  return subscription ? pilotReport(value) : value;
}

const safeDiagnostics = new Set([
  chatGPTHint,
  hostedHint,
  "Expected a Pi run UUID",
  "The selected pause changed",
  "Check the external Pi profile and local loopback model.",
  "Saved Plan reservations changed",
  "--workflow and --from-plan require a local start",
  "Saved Plans require local low or medium risk without delivery gates",
  "Saved Plans require a local start without delivery gates",
  "Saved Plan inputs do not match this delivery",
  "Expected a completed planning-only run",
  "Saved Plan has incompatible spend or no remaining submissions",
  "Saved Plan store is unavailable",
  "Native saved Plan binding changed",
  "--review-plan requires a terminal. Use --decision for unattended responses",
  "--review-exhaustion requires a terminal. Use --decision for unattended responses",
  "No pending Review B to inspect. Inspect the local report",
  "Conflicting Review decision",
  "No pending Plan to review. Inspect the local report",
  "No initially eligible tasks. Inspect dependencies with --list-tasks",
  "Selected revision changed. Inspect the change again",
  "--pick-task requires a terminal. Use --task <id> for unattended starts",
  "Pi initialization failed",
  "Start requires a nonempty request key",
  "Conflicting start request key",
  "Unknown Pi run",
  "Reserved run store is missing",
  "Reserved run store identity changed",
  "Missing reserved run identity",
  "Incompatible or stale operator decision",
  "Resume the paused run before delivering an operator decision",
  "Durable graceful close completed; resume the original run",
  "The run directory must be outside the project",
  "Expected a positive maximum submission count",
  "The approved OpenSpec task must have complete mappings",
]);

/** Keeps interactive errors actionable without printing arbitrary SDK, Git or tool diagnostics. */
export function terminalDiagnostic(error: unknown) {
  return error instanceof Error && safeDiagnostics.has(error.message)
    ? error.message
    : "Delivery stopped. Inspect the original private run evidence, or verify the command inputs with --help.";
}
