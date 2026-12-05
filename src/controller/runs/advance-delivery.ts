import { createFixturePlanner } from "../../adapters/fixture-planner.js";
import { type PlanRoleAdapter, runPlanRoleAdapter } from "../../adapters/plan-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import type { FixtureCheckTarget } from "../../runner/fixture-check.js";
import {
  AcquireOutcomeKind,
  IntentStatus,
  type RunRecord,
  type RunStore,
} from "../../store/run-store.js";
import { advanceImplement } from "./advance-implement.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { digestRecord } from "./manifest-digest.js";
import { bindDeliveryGrants, recoverPlanEntry } from "./plan-entry.js";
import { preparePlanCompletion, sealedPlanInput, verifyPlanCompletion } from "./plan-result.js";
import { ResumeTransition } from "./resume-transition.js";
import { abandonedRunOwner, localRunOwner, lockRunWriter } from "./run-writer-lock.js";
import { settleFixtureAttempt } from "./settle-fixture-attempt.js";

/** Restores accepted delivery receipts and advances at most one queued stage under the run lock. */
export async function advanceDelivery(
  store: RunStore,
  observed: RunRecord,
  signal?: AbortSignal,
  adapter: PlanRoleAdapter = createFixturePlanner(),
  check?: FixtureCheckTarget,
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
  const saved = await store.stages.findPlan(invocation);
  if (saved !== undefined) {
    const { artifact, scenarios } = await verifyPlanCompletion(run, invocation, saved);
    return await advanceImplement(
      store,
      run,
      saved.successor,
      { plan: artifact, scenarios },
      saved.artifactBytes,
      signal,
      check,
    );
  }

  const plan = sealedPlanInput(run, invocation);
  /** Recomputes the shared planning grant under the ledger writer lock. */
  const readGrant = (current: RunRecord) => bindDeliveryGrants(current, plan.tasks);
  const acquired = await store.stages.acquirePlan(
    entry,
    localRunOwner(),
    abandonedRunOwner(run.lease),
    readGrant,
    maxFixtureFailures,
  );
  if (acquired.kind !== AcquireOutcomeKind.Acquired) {
    return acquired.kind;
  }
  const { lease } = acquired;
  return await settleFixtureAttempt(
    store,
    lease,
    {
      /** Calls Plan using the sealed inputs and prepares the validated graph handoff on success. */
      async invoke() {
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
        if (result.kind !== RoleOutcomeKind.Succeeded) {
          return result;
        }
        const completion = await preparePlanCompletion(run, invocation, result.artifact);
        return { kind: result.kind, completion };
      },
      /** Commits only while the captured Plan grant still applies. */
      accept(completion) {
        return store.stages.completePlan(lease, completion, readGrant);
      },
    },
    signal,
  );
}
