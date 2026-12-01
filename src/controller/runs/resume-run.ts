import { dirname } from "node:path";
import { createFixtureRoleAdapter } from "../../adapters/fixture-role-adapter.js";
import { type IntakeRoleAdapter, runIntakeRoleAdapter } from "../../adapters/intake-role.js";
import { type RunRecord, RunStore } from "../../store/run-store.js";
import { assertOutsideProject, runDatabasePath, stateDirectory } from "./local-state.js";
import { publishReports } from "./reports.js";
import { manifestIdentity, runSummary, storedIntake } from "./run-view.js";
import { abandonedRunOwner, localRunOwner, lockRunWriter } from "./run-writer-lock.js";

function fixtureInput(run: RunRecord) {
  if (run.intent.stage !== "observe-intake") {
    throw new Error(`No qualified fixture for stored stage '${run.intent.stage}'`);
  }
  const { status, initialTaskIds } = storedIntake(run);
  if (
    (status !== "ready" && status !== "planning_required") ||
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
  runId: string,
  databasePath: string,
  adapter: IntakeRoleAdapter,
  signal?: AbortSignal,
): Promise<"committed" | "interrupted" | "finished" | "busy"> {
  using lock = lockRunWriter(databasePath, runId);
  if (!lock) {
    return "busy";
  }
  const run = store.findRun(runId);
  if (!run) {
    throw new Error(`Run disappeared during resume: ${runId}`);
  }
  const acquired = store.acquire(runId, localRunOwner(), abandonedRunOwner(run.lease));
  if (acquired.kind !== "acquired") {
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
    if (result.kind === "interrupted") {
      store.release(lease);
      return "interrupted";
    }
    const accepted = store.complete(lease, {
      status: result.kind,
      resultJson: JSON.stringify(result),
    });
    return accepted ? "committed" : "busy";
  } catch (error) {
    store.release(lease);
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
  const databasePath = runDatabasePath(directory);
  const store = new RunStore(databasePath);
  try {
    const run = store.findRun(runId);
    if (!run) {
      throw new Error(`Unknown run ${runId}`);
    }
    assertOutsideProject(directory, run.project);
    assertOutsideProject(dirname(databasePath), run.project);
    const transition =
      run.intent.status === "pending"
        ? await advanceFixture(store, runId, databasePath, adapter, signal)
        : "finished";
    const current = store.findRun(runId);
    if (!current) {
      throw new Error(`Run disappeared during resume: ${runId}`);
    }
    await publishReports(store, current);
    return { ...runSummary(current), transition };
  } finally {
    store.close();
  }
}
