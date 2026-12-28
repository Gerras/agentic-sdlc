import type { Context } from "@earendil-works/chord/context";
import type { TaskOutcome, Tx } from "@earendil-works/pi-durable";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { RiskStopped } from "./risk.js";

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
    readonly unresolvedSendId?: string,
  ) {
    super(`${denialMessage(denial)}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

/** Identifies a failed role's own unresolved transport submission for terminal classification. */
export class UnresolvedInferenceError extends Error {
  constructor(
    readonly sendId: string,
    error: unknown,
  ) {
    super(error instanceof Error ? error.message : String(error), { cause: error });
  }
}

export const RoleCompletion = {
  Completed: "completed",
  Failed: "failed",
  Paused: "paused",
  Stopped: "stopped",
} as const;

/** Distinguishes a committed terminal failure from a successfully returned role value. */
type RoleOutcome<T> =
  | { kind: typeof RoleCompletion.Completed; value: T }
  | { kind: typeof RoleCompletion.Failed | typeof RoleCompletion.Stopped };

/** The native failure carries either a denied reservation or the failing role's unresolved send. */
type InferenceFailureDetail =
  | { inferenceDenial: InferenceDenial; unresolvedSendId?: string }
  | { unresolvedSendId: string };

/** A native task failure that retains the typed gate's refusal alongside its role diagnostic. */
type DeniedOutcome = {
  status: typeof TaskStatus.Terminal;
  outcome: {
    status: typeof TaskOutcomeStatus.Failed;
    error: { message: string; detail: InferenceFailureDetail };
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

/** Records actual inference refusals or unresolved sends as native failures, retiring the writer atomically. */
export async function budgetedRole<T>(
  runtime: FailureWriter,
  context: Context,
  run: () => Promise<T>,
  onFailure?: (tx: Tx) => Promise<void>,
): Promise<RoleOutcome<T>> {
  try {
    return { kind: RoleCompletion.Completed, value: await run() };
  } catch (error) {
    if (error instanceof RiskStopped) {
      return { kind: RoleCompletion.Stopped };
    }
    if (!(error instanceof InferenceDeniedError || error instanceof UnresolvedInferenceError)) {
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
          error: {
            message: error.message,
            detail:
              error instanceof InferenceDeniedError
                ? {
                    inferenceDenial: error.denial,
                    ...(error.unresolvedSendId === undefined
                      ? {}
                      : { unresolvedSendId: error.unresolvedSendId }),
                  }
                : { unresolvedSendId: error.sendId },
          },
        },
      };
    }, context);
    return { kind: RoleCompletion.Failed };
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

/** Reads the exact unresolved send associated with a native terminal role failure. */
export function recordedUnresolvedSend(outcome: TaskOutcome<unknown> | undefined) {
  if (outcome?.status !== TaskOutcomeStatus.Failed) {
    return undefined;
  }
  const detail = outcome.error.detail;
  if (
    detail &&
    typeof detail === "object" &&
    !Array.isArray(detail) &&
    "unresolvedSendId" in detail &&
    typeof detail.unresolvedSendId === "string"
  ) {
    return detail.unresolvedSendId;
  }
  return undefined;
}
