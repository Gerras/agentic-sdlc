import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createFixtureRoleAdapter } from "../../adapters/fixture-role-adapter.js";
import {
  type IntakeRoleAdapter,
  intakeStage,
  runIntakeRoleAdapter,
} from "../../adapters/intake-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import { AcquireOutcomeKind, type RunRecord, RunStore } from "../../store/run-store.js";
import { IntakeStatus } from "../intake/intake-status.js";
import { hasCode } from "../intake/paths.js";
import { runDatabaseFilename, stateDirectory } from "./local-state.js";
import { publishReports } from "./reports.js";
import { manifestIdentity, runSummary, storedIntake } from "./run-view.js";

const ResumeTransition = {
  Committed: "committed",
  Interrupted: RoleOutcomeKind.Interrupted,
  Finished: AcquireOutcomeKind.Finished,
  Busy: AcquireOutcomeKind.Busy,
} as const;
type ResumeTransition = (typeof ResumeTransition)[keyof typeof ResumeTransition];

function ownerHasExited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // Permission denial or a reused live PID cannot prove the prior process is gone.
    return hasCode(error, "ESRCH");
  }
}

function fixtureInput(run: RunRecord) {
  if (run.intent.stage !== intakeStage) {
    throw new Error(`No qualified fixture for stored stage '${run.intent.stage}'`);
  }
  const { status, initialTaskIds } = storedIntake(run);
  if (
    (status !== IntakeStatus.Ready && status !== IntakeStatus.PlanningRequired) ||
    !Array.isArray(initialTaskIds) ||
    !initialTaskIds.every((id): id is string => typeof id === "string")
  ) {
    throw new Error("Invalid stored input for the intake fixture");
  }
  return {
    inputDigest: manifestIdentity(run).manifestDigest,
    intake: { status, initialTaskIds },
  } as const;
}

async function advanceFixture(
  store: RunStore,
  run: RunRecord,
  adapter: IntakeRoleAdapter,
  signal?: AbortSignal,
): Promise<ResumeTransition> {
  const owner = { ownerId: randomUUID(), ownerPid: process.pid };
  const abandoned = run.lease && ownerHasExited(run.lease.ownerPid) ? run.lease : undefined;
  const acquired = await store.acquire(run.runId, owner, abandoned);
  if (acquired.kind !== AcquireOutcomeKind.Acquired) {
    return acquired.kind;
  }

  const { lease } = acquired;
  try {
    const invocation = {
      ...fixtureInput(run),
      runId: run.runId,
      generation: lease.generation,
      attemptId: run.intent.invocationId,
    };
    const result = await runIntakeRoleAdapter(adapter, invocation, signal);
    if (result.kind === RoleOutcomeKind.Interrupted) {
      await store.release(lease);
      return ResumeTransition.Interrupted;
    }
    const accepted = await store.complete(lease, {
      status: result.kind,
      resultJson: JSON.stringify(result),
    });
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
  const store = await RunStore.open(join(stateDirectory(configuredState), runDatabaseFilename));
  try {
    const run = await store.findRun(runId);
    if (!run) {
      throw new Error(`Unknown run ${runId}`);
    }
    const transition = await advanceFixture(store, run, adapter, signal);
    const current = await store.findRun(runId);
    if (!current) {
      throw new Error(`Run disappeared during resume: ${runId}`);
    }
    await publishReports(store, current);
    return { ...runSummary(current), transition };
  } finally {
    await store.close();
  }
}
