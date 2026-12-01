import { dirname } from "node:path";
import { type RunRecord, RunStore } from "../../store/run-store.js";
import { observeCandidate } from "../policy/candidate-observation.js";
import { type PolicyEvent, PolicyEventKind, readPolicyEvent } from "../policy/routing.js";
import { assertOutsideProject, runDatabasePath, stateDirectory } from "./local-state.js";
import { publishReports } from "./reports.js";
import { runPolicyStatus } from "./run-policy.js";
import { runSummary } from "./run-view.js";
import { verifiedManifest } from "./sealed-inputs.js";

export type PolicyCommand =
  | {
      kind: typeof PolicyEventKind.Observe;
      taskId: string;
      scope: readonly string[];
      action: string;
      candidate?: string;
    }
  | Exclude<PolicyEvent, { kind: typeof PolicyEventKind.Observe }>;

async function proposedEvent(run: RunRecord, command: PolicyCommand) {
  if (command.kind !== PolicyEventKind.Observe) {
    return readPolicyEvent(command);
  }

  const inputs = verifiedManifest(run);
  const task = runPolicyStatus(run, inputs).tasks.find(({ id }) => id === command.taskId);
  if (!task) {
    throw new Error(`Unknown policy task ${command.taskId}`);
  }
  // A scope-only request on an observed candidate still includes that candidate's actual diff.
  const revision = command.candidate ?? task.revision;
  const observed =
    revision === inputs.manifestDigest && command.candidate === undefined
      ? undefined
      : await observeCandidate(run, revision);
  const scope = [...new Set([...command.scope, ...(observed?.scope ?? [])])];
  return readPolicyEvent({
    kind: command.kind,
    taskId: command.taskId,
    action: command.action,
    scope,
    revision: observed?.revision ?? inputs.manifestDigest,
  });
}

export async function inspectRunPolicy(
  runId: string,
  configuredState?: string,
  command?: PolicyCommand,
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
    if (command !== undefined) {
      const event = await proposedEvent(run, command);
      // Validate the proposed transition against the history whose version we compare at commit.
      runPolicyStatus(run, verifiedManifest(run), event);
      await store.appendPolicyEvent(runId, run.policyEvents.length, JSON.stringify(event));
    }
    const current = command === undefined ? run : await store.findRun(runId);
    if (!current) {
      throw new Error(`Run disappeared while inspecting policy: ${runId}`);
    }
    const summary = runSummary(current);
    try {
      await publishReports(store, current);
      return summary;
    } catch (error) {
      // The ledger remains authoritative if the human-readable report needs repair.
      const reason = error instanceof Error ? error.message : String(error);
      return { ...summary, reportPublicationError: reason };
    }
  } finally {
    await store.close();
  }
}
