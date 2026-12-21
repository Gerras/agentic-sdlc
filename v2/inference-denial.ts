import type { Context } from "@earendil-works/chord/context";
import type { TaskOutcome, Tx } from "@earendil-works/pi-durable";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";

export const InferenceDenial = {
  Exhausted: "exhausted",
  Unresolved: "unresolved",
} as const;

/** A refusal from the actual native request reservation gate. */
export type InferenceDenial = (typeof InferenceDenial)[keyof typeof InferenceDenial];

/** Explains a typed refusal without interpreting provider diagnostics. */
export function denialMessage(denial: InferenceDenial) {
  return denial === InferenceDenial.Exhausted
    ? "Inference submission budget exhausted"
    : "Inference submission for this invocation is unresolved";
}

/** Carries an actual reservation denial and the original SDK role failure to its native task. */
export class InferenceDeniedError extends Error {
  constructor(
    readonly denial: InferenceDenial,
    error: unknown,
  ) {
    super(`${denialMessage(denial)}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

/** A native task failure that retains the typed gate's refusal alongside its role diagnostic. */
type DeniedOutcome = {
  status: typeof TaskStatus.Terminal;
  outcome: {
    status: typeof TaskOutcomeStatus.Failed;
    error: { message: string; detail: { inferenceDenial: InferenceDenial } };
  };
};

/** Native task access for recording role denials and retiring a failed writer. */
type FailureWriter = {
  signal: AbortSignal;
  commit(
    change: (tx: Tx) => DeniedOutcome | undefined | Promise<DeniedOutcome | undefined>,
    context: Context,
  ): Promise<void>;
};

/** Records actual inference refusals as typed native failures, retiring a writer before other faults propagate. */
export async function budgetedRole<T>(
  runtime: FailureWriter,
  context: Context,
  run: () => Promise<T>,
  onFailure?: (tx: Tx) => Promise<void>,
) {
  try {
    return { value: await run() };
  } catch (error) {
    if (!(error instanceof InferenceDeniedError)) {
      if (onFailure && !runtime.signal.aborted) {
        await runtime.commit(async (tx) => {
          await onFailure(tx);
          return undefined;
        }, context);
      }
      throw error;
    }
    await runtime.commit(async (tx) => {
      await onFailure?.(tx);
      return {
        status: TaskStatus.Terminal,
        outcome: {
          status: TaskOutcomeStatus.Failed,
          error: { message: error.message, detail: { inferenceDenial: error.denial } },
        },
      };
    }, context);
    return undefined;
  }
}

/** Reads the typed native terminal failure detail after reopen. */
export function recordedDenial(outcome: TaskOutcome<unknown> | undefined) {
  if (outcome?.status !== TaskOutcomeStatus.Failed) {
    return undefined;
  }
  const detail = outcome.error.detail;
  if (
    detail &&
    typeof detail === "object" &&
    !Array.isArray(detail) &&
    "inferenceDenial" in detail
  ) {
    if (
      detail.inferenceDenial === InferenceDenial.Exhausted ||
      detail.inferenceDenial === InferenceDenial.Unresolved
    ) {
      return detail.inferenceDenial;
    }
  }
  return undefined;
}
