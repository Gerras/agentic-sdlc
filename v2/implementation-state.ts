import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, DocumentReader, Tx } from "@earendil-works/pi-durable";
import { requireArchitecture } from "./architecture.js";
import type { Attempt } from "./attempt.js";
import { checkout, digest } from "./candidate.js";
import { exhaustedReason } from "./durable-report.js";
import type { BudgetWriter } from "./inference-access.js";
import { readBudget } from "./inference-budget.js";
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

/** Rejects stale initial-writer grants and receipts against the current native Run document. */
async function currentImplementation(
  tx: Tx,
  id: ConversationId,
  execution: WriterExecution,
  result?: Attempt,
) {
  const state = await readTransactionalRun(tx, id);
  requireArchitecture(state);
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
): Promise<WriterExecution | undefined> {
  if (state.escalation || state.status === RunStatus.BudgetBlocked) {
    return undefined;
  }
  requireArchitecture(state);
  const last = state.implementations.at(-1);
  if (last?.status === WriterExecutionStatus.Running) {
    const started = await runtime.memo<boolean>(`sdk-effect:${last.invocationId}`, context);
    if (started === undefined) {
      return last;
    }
    retireImplementation(last, started, restarts);
    const budget = await readBudget(runtime, runtime.conversationId, context);
    if (budget.remaining === 0) {
      state.status = RunStatus.BudgetBlocked;
      state.reason = exhaustedReason(budget);
      await runtime.commit(async (tx) => {
        await writeRun(tx, runtime.conversationId, state);
        return undefined;
      }, context);
      return undefined;
    }
  }
  const generation = (last?.generation ?? 0) + 1;
  const execution: WriterExecution = {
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
  return root;
}
