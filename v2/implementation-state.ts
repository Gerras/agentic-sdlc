import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, DocumentReader, Tx } from "@earendil-works/pi-durable";
import { verifiedPrerequisite } from "./acceptance.js";
import type { Attempt } from "./attempt.js";
import { applyPatch, checkout, digest, git, patchBytes } from "./candidate.js";
import { requireCurrentPlan } from "./delivery.js";
import { exhaustedReason } from "./durable-report.js";
import type { BudgetWriter } from "./inference-access.js";
import { readBudget } from "./inference-budget.js";
import { splitScopes } from "./split-scope.js";
import {
  type RunState,
  RunStatus,
  readTransactionalRun,
  requireWriter,
  type WriterExecution,
  WriterExecutionStatus,
  writeRun,
} from "./workflow-state.js";

/** Native runtime access needed to reserve the initial writer and detect uncertain replay. */
type ImplementRuntime = BudgetWriter &
  DocumentReader & {
    memo<T extends boolean>(key: string, context: Context): Promise<T | undefined>;
    memo<T extends boolean>(key: string, candidate: T, context: Context): Promise<T>;
  };

/** Resolves the selected task from the approved Plan and the verified native handoff. */
function writerScope(state: RunState, prerequisiteDigest: string | undefined) {
  const plan = requireCurrentPlan(state);
  if (state.prerequisite) {
    const verified = verifiedPrerequisite(state);
    if (verified.digest !== prerequisiteDigest) {
      throw new Error("Stale split prerequisite checkpoint");
    }
    return { taskId: verified.childId, prerequisiteDigest: verified.digest };
  }
  if (prerequisiteDigest !== undefined) {
    throw new Error("Missing split prerequisite");
  }
  if (!plan.revision) {
    return {};
  }
  const split = splitScopes(state, plan);
  if (!split.supported) {
    throw new Error("Split delivery is outside the approved policy");
  }
  return { taskId: split.prerequisite.task.id };
}

/** Rejects stale initial-writer grants and receipts against the current native Run document. */
async function currentImplementation(
  tx: Tx,
  id: ConversationId,
  execution: WriterExecution,
  result?: Attempt,
) {
  const state = await readTransactionalRun(tx, id);
  const scope = writerScope(state, execution.prerequisiteDigest);
  if (execution.taskId !== scope.taskId) {
    throw new Error("Stale Implement task identity");
  }
  const current = state.implementations.at(-1);
  requireWriter(current, execution, "Implement", result);
  if (!current || state.attempts.length > 0) {
    throw new Error("Initial candidate is already committed");
  }
  return { state, current };
}

/** Admits a native Implement mutation only for the active writer identity and workspace. */
export async function grantImplementationWrite(
  tx: Tx,
  id: ConversationId,
  execution: WriterExecution,
) {
  await currentImplementation(tx, id, execution);
}

/** Publishes the initial candidate exactly once with its writer generation in the native transaction. */
export async function commitImplementation(
  tx: Tx,
  id: ConversationId,
  execution: WriterExecution,
  result: Attempt,
) {
  const { state, current } = await currentImplementation(tx, id, execution, result);
  current.status = WriterExecutionStatus.Completed;
  state.attempts.push(result);
  await writeRun(tx, id, state);
}

/** Records a terminal writer failure without leaving its generation active. */
export async function failImplementation(tx: Tx, id: ConversationId, execution: WriterExecution) {
  const { state, current } = await currentImplementation(tx, id, execution);
  current.status = WriterExecutionStatus.Failed;
  await writeRun(tx, id, state);
}

/** Records the retired workspace observation without using it as a basis for a successor. */
function retireImplementation(execution: WriterExecution, started: boolean, restarts: number) {
  execution.status = WriterExecutionStatus.Interrupted;
  execution.effectStarted = started;
  execution.restartCount = restarts;
  try {
    execution.observedDigest = digest(execution.root);
  } catch (error) {
    execution.observationError = String(error);
  }
}

/** Commits a fresh generation before any native SDK dispatch or workspace creation.
 * A committed effect memo requires a new pinned checkout on replay. */
export async function prepareImplementation(
  state: RunState,
  runtime: ImplementRuntime,
  context: Context,
  restarts: number,
  prerequisiteDigest?: string,
): Promise<WriterExecution | undefined> {
  if (state.escalation || state.status === RunStatus.BudgetBlocked) {
    return undefined;
  }
  const scope = writerScope(state, prerequisiteDigest);
  const last = state.implementations.at(-1);
  if (last?.status === WriterExecutionStatus.Running) {
    if (last.taskId !== scope.taskId || last.prerequisiteDigest !== scope.prerequisiteDigest) {
      throw new Error("Stale Implement task identity");
    }
    const started = await runtime.memo<boolean>(`sdk-effect:${last.invocationId}`, context);
    if (started === undefined) {
      return last;
    }
    retireImplementation(last, started, restarts);
    const budget = await readBudget(runtime, runtime.conversationId, context);
    if (budget.remaining === 0 || scope.taskId) {
      state.status = budget.remaining === 0 ? RunStatus.BudgetBlocked : RunStatus.Unverified;
      state.reason =
        budget.remaining === 0
          ? exhaustedReason(budget)
          : "Interrupted split writer requires developer review.";
      await runtime.commit(async (tx) => {
        await writeRun(tx, runtime.conversationId, state);
        return undefined;
      }, context);
      return undefined;
    }
  }
  if (scope.taskId && last?.taskId === scope.taskId) {
    throw new Error("Split writer already started");
  }
  const generation = (last?.generation ?? 0) + 1;
  const execution: WriterExecution = {
    ...scope,
    generation,
    invocationId: randomUUID(),
    root:
      generation === 1
        ? state.admission.root
        : join(state.admission.directory, `candidate-implement-${generation}`),
    status: WriterExecutionStatus.Running,
  };
  state.implementations.push(execution);
  await runtime.commit(async (tx) => {
    await writeRun(tx, runtime.conversationId, state);
    return undefined;
  }, context);
  return execution;
}

/** Takes the native effect memo before any mutable work and recreates the exact pinned base on retry. */
export async function implementationWorkspace(
  state: RunState,
  execution: WriterExecution,
  runtime: ImplementRuntime,
  context: Context,
) {
  await runtime.memo(`sdk-effect:${execution.invocationId}`, true, context);
  if (execution.generation > 1) {
    if (existsSync(execution.root)) {
      throw new Error("Fresh implementation workspace already exists");
    }
    checkout(state.admission.project, execution.root, state.admission.base);
  }
  const root = realpathSync(execution.root);
  if (root !== execution.root || digest(root) !== state.admission.original) {
    throw new Error("Implementation workspace does not reproduce the original pinned tree");
  }
  if (state.prerequisite) {
    const { candidate } = state.prerequisite;
    applyPatch(root, patchBytes(candidate));
    if (git(root, "write-tree").trim() !== candidate.tree || digest(root) !== candidate.digest) {
      throw new Error("Split workspace does not reproduce the prerequisite");
    }
  }
  return root;
}
