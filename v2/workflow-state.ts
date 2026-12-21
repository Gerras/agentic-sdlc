import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  type ConversationId,
  type DocumentReader,
  defineDoc,
  defineSignal,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { Attempt } from "./attempt.js";
import type { planTask } from "./delivery.js";
import { DeliveryDocumentKind } from "./durable-contract.js";
import type { DeliveryInputs } from "./invoke.js";
import type { ReviewDecision, ReviewResult } from "./review.js";

/** The admitted immutable delivery context and selected local SDK profile. */
export type Admission = Omit<DeliveryInputs, "pi" | "budget"> & {
  change: string;
  requestKey: string;
  profile: string;
  model: string;
  awaitRepairApproval: boolean;
  maximumSubmissions: number;
};

export const RunStatus = {
  Running: "running",
  Waiting: "waiting",
  Interrupted: "interrupted",
  BudgetBlocked: "budget_blocked",
  Accepted: "accepted",
  Unverified: "unverified",
} as const;

export const RepairExecutionStatus = {
  Running: "running",
  Interrupted: "interrupted",
  Completed: "completed",
  Failed: "failed",
} as const;

/** A single durable repair execution generation, including its private workspace and producer identity. */
export type RepairExecution = {
  generation: number;
  invocationId: string;
  root: string;
  status: (typeof RepairExecutionStatus)[keyof typeof RepairExecutionStatus];
  restartCount?: number;
  effectStarted?: boolean;
  observedDigest?: string;
  observationError?: string;
};

export const DecisionKind = {
  ApproveRepair: "approve-repair",
  RetryRepair: "retry-repair",
} as const;

/** A decision authorizes precisely one parked Repair task and generation. */
export type PendingDecision = {
  token: string;
  taskId: TaskId<null>;
  candidateDigest: string;
  reviewDigest: string;
  generation: number;
  kind: (typeof DecisionKind)[keyof typeof DecisionKind];
};

/** The conversation document owns admission, accepted evidence and the bounded repair traversal. */
export type RunState = {
  admission: Admission;
  workflowTask?: TaskId<null>;
  status: (typeof RunStatus)[keyof typeof RunStatus];
  plan?: Awaited<ReturnType<typeof planTask>>;
  attempts: Attempt[];
  repairs: number;
  repairTask?: TaskId<null>;
  finding?: Extract<ReviewResult, { decision: typeof ReviewDecision.ChangesRequested }>;
  executions: RepairExecution[];
  pending?: PendingDecision;
  decisions: PendingDecision[];
  reason?: string;
};

export const Run = defineDoc<{ state: JsonValue }>({
  kind: DeliveryDocumentKind,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ state: null }),
  checkpointWhen: () => true,
});

export const OperatorDecision = defineSignal({
  name: "sdlc.operator-decision",
  version: 1,
  schema: obj({ token: str() }),
});

/** Decodes a trusted versioned document written exclusively by this workflow. */
function stateOf(value: JsonValue | undefined) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("admission" in value)) {
    throw new Error("Missing admitted Pi run");
  }
  // Only the workflow writes this versioned document; role JSON is validated before admission.
  return structuredClone(value) as unknown as RunState;
}

/** Materializes the trusted versioned document written exclusively by this workflow. */
export async function readRun(reader: DocumentReader, id: ConversationId, context: Context) {
  const doc = await reader.snapshot(Run, id, context);
  return stateOf(doc?.state);
}

/** Writes the structured evidence within the caller's native Durable transaction. */
export async function writeRun(tx: Tx, id: ConversationId, state: RunState) {
  const doc = await tx.doc(Run, id);
  // The plain domain objects contain only JSON data; serialization omits optional undefined fields.
  doc.state = JSON.parse(JSON.stringify(state)) as JsonValue;
}

/** Reads the authoritative generation in a native transaction and rejects stale receipts. */
async function currentRepair(
  tx: Tx,
  id: ConversationId,
  execution: RepairExecution,
  result?: Attempt,
) {
  const doc = await tx.doc(Run, id);
  // A transaction draft is a proxy; materialize JSON before checking its current generation.
  const state = stateOf(JSON.parse(JSON.stringify(doc.state)) as JsonValue);
  requireRepairWriter(state, execution, result);
  const current = state.executions.at(-1);
  if (!current) {
    throw new Error("Missing Repair execution");
  }
  return { state, current };
}

/** Commits a Repair receipt only if the current transactional document still grants its generation. */
export async function commitRepair(
  tx: Tx,
  id: ConversationId,
  execution: RepairExecution,
  result: Attempt,
) {
  const { state, current } = await currentRepair(tx, id, execution, result);
  current.status = RepairExecutionStatus.Completed;
  state.attempts.push(result);
  await writeRun(tx, id, state);
}

/** Records the failed generation atomically with its native task's terminal budget denial. */
export async function failRepair(tx: Tx, id: ConversationId, execution: RepairExecution) {
  const { state, current } = await currentRepair(tx, id, execution);
  current.status = RepairExecutionStatus.Failed;
  await writeRun(tx, id, state);
}
/** Requires the accepted Plan and exact A before a repair or review can proceed. */
export function reviewed(state: RunState) {
  const first = state.attempts[0];
  if (!state.plan || !first || !state.finding) {
    throw new Error("Missing accepted Plan, A or Review finding");
  }
  return { first, plan: state.plan.accepted, finding: state.finding };
}

/** Rejects an old generation or a result with a producer different from its active workspace. */
export function requireRepairWriter(state: RunState, execution: RepairExecution, result?: Attempt) {
  const current = state.executions.at(-1);
  if (
    current?.status !== RepairExecutionStatus.Running ||
    current.generation !== execution.generation ||
    current.invocationId !== execution.invocationId ||
    current.root !== execution.root ||
    (result &&
      (result.root !== execution.root ||
        result.candidate.binding.invocationId !== execution.invocationId ||
        result.implementation.invocationId !== execution.invocationId))
  ) {
    throw new Error("Stale Repair ownership generation or result");
  }
}
