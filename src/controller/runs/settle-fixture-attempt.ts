import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import {
  type RunStore,
  type StageCompletion,
  StageCompletionKind,
  type StageLease,
} from "../../store/run-store.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { ResumeTransition } from "./resume-transition.js";

/** A fixture result ready to commit, or a worker outcome with no accepted artifact. */
type PreparedRoleOutcome =
  | { kind: typeof RoleOutcomeKind.Succeeded; completion: StageCompletion }
  | { kind: Exclude<RoleOutcomeKind, typeof RoleOutcomeKind.Succeeded> };

/** The worker invocation and its stage-specific transaction after acquisition of the lease. */
type FixtureAttempt = {
  invoke(): Promise<PreparedRoleOutcome>;
  accept(completion: StageCompletion): Promise<StageCompletionKind>;
};

/** Settles the acquired fixture lease, recording failures and fencing the completed result. */
export async function settleFixtureAttempt(
  store: RunStore,
  lease: StageLease,
  attempt: FixtureAttempt,
  signal?: AbortSignal,
): Promise<ResumeTransition> {
  try {
    const result = await attempt.invoke();
    if (result.kind === RoleOutcomeKind.Interrupted || signal?.aborted) {
      await store.release(lease);
      return ResumeTransition.Interrupted;
    }
    if (result.kind !== RoleOutcomeKind.Succeeded) {
      const failures = await store.stages.recordStageFailure(lease, result.kind);
      if (failures === undefined) {
        return ResumeTransition.Busy;
      }
      return failures >= maxFixtureFailures ? ResumeTransition.Blocked : result.kind;
    }
    const accepted = await attempt.accept(result.completion);
    switch (accepted) {
      case StageCompletionKind.Accepted:
        return ResumeTransition.Committed;
      case StageCompletionKind.Replayed:
        return ResumeTransition.Finished;
      case StageCompletionKind.Blocked:
        return ResumeTransition.Blocked;
      case StageCompletionKind.Stale:
        return ResumeTransition.Busy;
    }
  } catch (error) {
    await store.release(lease);
    throw error;
  }
}
