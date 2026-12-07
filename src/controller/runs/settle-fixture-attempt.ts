import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import {
  type RunStore,
  StageCompletionKind,
  type StageLease,
  type StageReceipt,
} from "../../store/run-store.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { ResumeTransition } from "./resume-transition.js";

/** A fixture result ready to commit, or a worker outcome with no accepted artifact. */
type PreparedRoleOutcome<Receipt extends StageReceipt> =
  | { kind: typeof RoleOutcomeKind.Succeeded; completion: Receipt }
  | { kind: Exclude<RoleOutcomeKind, typeof RoleOutcomeKind.Succeeded> }
  | { kind: typeof ResumeTransition.Blocked };

/** The worker invocation and its stage-specific transaction after acquisition of the lease. */
type FixtureAttempt<Receipt extends StageReceipt> = {
  invoke(): Promise<PreparedRoleOutcome<Receipt>>;
  accept(completion: Receipt): Promise<StageCompletionKind>;
};

/** Settles the fixture lease, releasing a blocked attempt and recording actual worker failures. */
export async function settleFixtureAttempt<Receipt extends StageReceipt>(
  store: RunStore,
  lease: StageLease,
  attempt: FixtureAttempt<Receipt>,
  signal?: AbortSignal,
): Promise<ResumeTransition> {
  try {
    const result = await attempt.invoke();
    if (result.kind === RoleOutcomeKind.Interrupted || signal?.aborted) {
      await store.release(lease);
      return ResumeTransition.Interrupted;
    }
    if (result.kind === ResumeTransition.Blocked) {
      return (await store.release(lease)) ? ResumeTransition.Blocked : ResumeTransition.Busy;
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
