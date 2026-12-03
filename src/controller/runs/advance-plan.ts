import { createFixturePlanner } from "../../adapters/fixture-planner.js";
import { type PlanRoleAdapter, runPlanRoleAdapter } from "../../adapters/plan-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import {
  AcquireOutcomeKind,
  IntentStatus,
  PlanCompletionKind,
  type RunRecord,
  type RunStore,
} from "../../store/run-store.js";
import { digestRecord } from "./manifest-digest.js";
import { bindPlanGrant, recoverPlanEntry } from "./plan-entry.js";
import { preparePlanCompletion, sealedPlanInput, verifyPlanCompletion } from "./plan-result.js";
import { maxPlanFailures } from "./plan-retry.js";
import { abandonedRunOwner, localRunOwner, lockRunWriter } from "./run-writer-lock.js";

export const ResumeTransition = {
  Committed: "committed",
  Interrupted: RoleOutcomeKind.Interrupted,
  Finished: AcquireOutcomeKind.Finished,
  Busy: AcquireOutcomeKind.Busy,
  Blocked: PlanCompletionKind.Blocked,
  Failed: RoleOutcomeKind.Failed,
  InvalidOutput: RoleOutcomeKind.InvalidOutput,
} as const;
export type ResumeTransition = (typeof ResumeTransition)[keyof typeof ResumeTransition];

export async function advancePlan(
  store: RunStore,
  observed: RunRecord,
  signal?: AbortSignal,
  adapter: PlanRoleAdapter = createFixturePlanner(),
): Promise<ResumeTransition> {
  if (observed.intent.status !== IntentStatus.succeeded) {
    return ResumeTransition.Finished;
  }
  const { runId, intent } = observed;
  const pending = await store.findEntryDispatch(runId, intent.invocationId);
  if (pending === undefined) {
    await recoverPlanEntry(store, observed);
    return ResumeTransition.Finished;
  }

  using lock = lockRunWriter(store.databasePath, runId);
  if (!lock) {
    return ResumeTransition.Busy;
  }
  const run = await store.findRun(runId);
  if (!run) {
    throw new Error(`Run disappeared during Plan resume: ${runId}`);
  }
  const entry = await recoverPlanEntry(store, run);
  if (entry === undefined) {
    throw new Error("The recorded Plan entry disappeared during resume");
  }
  const { invocation } = entry;
  const saved = await store.findPlan(invocation);
  if (saved !== undefined) {
    await verifyPlanCompletion(run, invocation, saved);
    return ResumeTransition.Finished;
  }

  const plan = sealedPlanInput(run, invocation);
  const readGrant = (current: RunRecord) => bindPlanGrant(current, plan.tasks);
  const acquired = await store.acquirePlan(
    entry,
    localRunOwner(),
    abandonedRunOwner(run.lease),
    readGrant,
    maxPlanFailures,
  );
  if (acquired.kind !== AcquireOutcomeKind.Acquired) {
    return acquired.kind;
  }
  const { lease } = acquired;
  try {
    const result = await runPlanRoleAdapter(
      adapter,
      {
        runId,
        attemptId: lease.attemptId,
        generation: lease.generation,
        inputDigest: digestRecord(plan),
        plan,
      },
      signal,
    );
    if (result.kind === RoleOutcomeKind.Interrupted) {
      await store.release(lease);
      return ResumeTransition.Interrupted;
    }
    if (result.kind !== RoleOutcomeKind.Succeeded) {
      const failures = await store.recordPlanFailure(lease, result.kind);
      if (failures === undefined) {
        return ResumeTransition.Busy;
      }
      return failures >= maxPlanFailures ? ResumeTransition.Blocked : result.kind;
    }
    const completion = await preparePlanCompletion(run, invocation, result.artifact);
    if (signal?.aborted) {
      await store.release(lease);
      return ResumeTransition.Interrupted;
    }
    const accepted = await store.completePlan(lease, completion, readGrant);
    switch (accepted) {
      case PlanCompletionKind.Accepted:
        return ResumeTransition.Committed;
      case PlanCompletionKind.Replayed:
        return ResumeTransition.Finished;
      case PlanCompletionKind.Blocked:
        return ResumeTransition.Blocked;
      case PlanCompletionKind.Stale:
        return ResumeTransition.Busy;
    }
  } catch (error) {
    await store.release(lease);
    throw error;
  }
}
