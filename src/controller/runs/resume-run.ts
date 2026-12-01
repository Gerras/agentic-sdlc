import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createFixtureRoleAdapter } from "../../adapters/fixture-role-adapter.js";
import { type IntakeRoleAdapter, runIntakeRoleAdapter } from "../../adapters/intake-role.js";
import { type RunRecord, RunStore } from "../../store/run-store.js";
import { hasCode } from "../intake/paths.js";
import { stateDirectory } from "./local-state.js";
import { publishReports } from "./reports.js";
import { manifestIdentity, runSummary, storedIntake } from "./run-view.js";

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
  run: RunRecord,
  adapter: IntakeRoleAdapter,
  signal?: AbortSignal,
): Promise<"committed" | "interrupted" | "finished" | "busy"> {
  const owner = { ownerId: randomUUID(), ownerPid: process.pid };
  const abandoned = run.lease && ownerHasExited(run.lease.ownerPid) ? run.lease : undefined;
  const acquired = await store.acquire(run.runId, owner, abandoned);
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
      await store.release(lease);
      return "interrupted";
    }
    const accepted = await store.complete(lease, {
      status: result.kind,
      resultJson: JSON.stringify(result),
    });
    return accepted ? "committed" : "busy";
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
  const store = await RunStore.open(join(stateDirectory(configuredState), "runs.sqlite"));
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
