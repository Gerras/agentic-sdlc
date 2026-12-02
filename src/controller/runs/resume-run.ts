import { createFixtureRoleAdapter } from "../../adapters/fixture-role-adapter.js";
import { type IntakeRoleAdapter, runIntakeRoleAdapter } from "../../adapters/intake-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import { AcquireOutcomeKind, IntentStatus, type RunStore } from "../../store/run-store.js";
import { openExistingRun } from "./local-state.js";
import { intakeObserverInput, preparePlanEntry, recoverPlanEntry } from "./plan-entry.js";
import { publishReports } from "./reports.js";
import { runSummary } from "./run-view.js";
import { abandonedRunOwner, localRunOwner, lockRunWriter } from "./run-writer-lock.js";
import { assertSupportedRunWorkflow } from "./sealed-inputs.js";

const ResumeTransition = {
  Committed: "committed",
  Interrupted: RoleOutcomeKind.Interrupted,
  Finished: AcquireOutcomeKind.Finished,
  Busy: AcquireOutcomeKind.Busy,
} as const;
type ResumeTransition = (typeof ResumeTransition)[keyof typeof ResumeTransition];

async function advanceFixture(
  store: RunStore,
  runId: string,
  adapter: IntakeRoleAdapter,
  signal?: AbortSignal,
): Promise<ResumeTransition> {
  using lock = lockRunWriter(store.databasePath, runId);
  if (!lock) {
    return ResumeTransition.Busy;
  }
  const run = await store.findRun(runId);
  if (!run) {
    throw new Error(`Run disappeared during resume: ${runId}`);
  }
  const acquired = await store.acquire(runId, localRunOwner(), abandonedRunOwner(run.lease));
  if (acquired.kind !== AcquireOutcomeKind.Acquired) {
    return acquired.kind;
  }

  const { lease } = acquired;
  try {
    const invocation = {
      ...intakeObserverInput(run),
      runId: run.runId,
      generation: lease.generation,
      attemptId: run.intent.invocationId,
    };
    const result = await runIntakeRoleAdapter(adapter, invocation, signal);
    if (result.kind === RoleOutcomeKind.Interrupted) {
      await store.release(lease);
      return ResumeTransition.Interrupted;
    }
    const successor =
      result.kind === RoleOutcomeKind.Succeeded
        ? await preparePlanEntry(run, result.observation)
        : undefined;
    const accepted = await store.complete(
      lease,
      { status: result.kind, resultJson: JSON.stringify(result) },
      successor,
    );
    return accepted ? ResumeTransition.Committed : ResumeTransition.Busy;
  } catch (error) {
    await store.release(lease);
    throw error;
  }
}

export async function resumeRun(
  runId: string,
  configuredState?: string,
  adapter: IntakeRoleAdapter = createFixtureRoleAdapter(),
  signal?: AbortSignal,
) {
  const { store, run } = await openExistingRun(runId, configuredState);
  try {
    assertSupportedRunWorkflow(run);
    const transition =
      run.intent.status === IntentStatus.pending
        ? await advanceFixture(store, runId, adapter, signal)
        : ResumeTransition.Finished;
    const current = await store.findRun(runId);
    if (!current) {
      throw new Error(`Run disappeared during resume: ${runId}`);
    }
    if (transition === ResumeTransition.Finished) {
      await recoverPlanEntry(store, current);
    }
    await publishReports(store, current);
    return { ...(await runSummary(store, current)), transition };
  } finally {
    await store.close();
  }
}
