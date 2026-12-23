import { pilotReport } from "./pilot-report.js";
import { interactiveReport, safeLabel } from "./progress-view.js";
import type { start } from "./start.js";

/** Selects the safe interactive summary while preserving the redirected machine-output contract. */
export function deliveryOutput(value: Awaited<ReturnType<typeof start>>, subscription: boolean) {
  if (!("budget" in value)) {
    return process.stdout.isTTY ? { ...value, change: safeLabel(value.change) } : value;
  }
  if (process.stdout.isTTY) {
    return interactiveReport(value);
  }
  return subscription ? pilotReport(value) : value;
}

const safeDiagnostics = new Set([
  "Pi initialization failed",
  "Start requires a nonempty request key",
  "Conflicting start request key",
  "Unknown Pi run",
  "Reserved run store is missing",
  "Reserved run store identity changed",
  "Missing reserved run identity",
  "Incompatible or stale operator decision",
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
