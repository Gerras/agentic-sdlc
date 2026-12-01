import { dirname } from "node:path";
import { createFixtureRoleAdapter } from "../../adapters/fixture-role-adapter.js";
import {
  type IntakeRoleAdapter,
  intakeStage,
  runIntakeRoleAdapter,
} from "../../adapters/intake-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import {
  AcquireOutcomeKind,
  IntentStatus,
  type RunRecord,
  RunStore,
} from "../../store/run-store.js";
import { IntakeStatus } from "../intake/intake-status.js";
import { assertOutsideProject, runDatabasePath, stateDirectory } from "./local-state.js";
import { publishReports } from "./reports.js";
import { runSummary } from "./run-view.js";
import { abandonedRunOwner, localRunOwner, lockRunWriter } from "./run-writer-lock.js";
import { storedIntake, verifiedManifest } from "./sealed-inputs.js";

const ResumeTransition = {
  Committed: "committed",
  Interrupted: RoleOutcomeKind.Interrupted,
  Finished: AcquireOutcomeKind.Finished,
  Busy: AcquireOutcomeKind.Busy,
} as const;
type ResumeTransition = (typeof ResumeTransition)[keyof typeof ResumeTransition];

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
    inputDigest: verifiedManifest(run).manifestDigest,
    intake: { status, initialTaskIds },
  } as const;
}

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
  const directory = stateDirectory(configuredState);
  const store = await RunStore.open(runDatabasePath(directory));
  try {
    const run = await store.findRun(runId);
    if (!run) {
      throw new Error(`Unknown run ${runId}`);
    }
    assertOutsideProject(directory, run.project);
    assertOutsideProject(dirname(store.databasePath), run.project);
    const transition =
      run.intent.status === IntentStatus.pending
        ? await advanceFixture(store, runId, adapter, signal)
        : ResumeTransition.Finished;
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
