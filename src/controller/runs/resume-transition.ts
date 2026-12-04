import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import { AcquireOutcomeKind, StageCompletionKind } from "../../store/run-store.js";

export const ResumeTransition = {
  Committed: "committed",
  Interrupted: RoleOutcomeKind.Interrupted,
  Finished: AcquireOutcomeKind.Finished,
  Busy: AcquireOutcomeKind.Busy,
  Blocked: StageCompletionKind.Blocked,
  Failed: RoleOutcomeKind.Failed,
  InvalidOutput: RoleOutcomeKind.InvalidOutput,
} as const;

/** Describes the disposition of the one stage selected by a resume command. */
export type ResumeTransition = (typeof ResumeTransition)[keyof typeof ResumeTransition];
