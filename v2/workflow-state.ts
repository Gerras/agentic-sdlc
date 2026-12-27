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
import type { Acceptance } from "./acceptance.js";
import type { Attempt } from "./attempt.js";
import type { PauseRecord } from "./control.js";
import type { planTask } from "./delivery.js";
import type { CheckLaunch } from "./durable-check.js";
import { DeliveryDocumentKind } from "./durable-contract.js";
import type { DeliveryInputs } from "./invoke.js";
import { type RepairCause, requireRepairCause } from "./repair-cause.js";
import type { RepeatedFailure } from "./repeated-failure.js";
import type { SubscriptionBlock } from "./subscription-session.js";

/** The admitted immutable delivery context and selected local SDK profile. */
export type Admission = Omit<DeliveryInputs, "pi" | "budget" | "grantWrite" | "activity"> & {
  change: string;
  requestKey: string;
  /** The complete resolved caller-input fingerprint retained in the native start catalog. */
  startFingerprint: string;
  /** Binds the authoritative per-run commit to its original shared reservation. */
  storeIdentity: string;
  profile: string;
  model: string;
  awaitRepairApproval: boolean;
  awaitExhaustionDecision: boolean;
  maximumSubmissions: number;
  traversalLimits: { repair: number; run: number; replan?: number };
};

export const RunStatus = {
  Running: "running",
  Pausing: "pausing",
  Paused: "paused",
  Cancelling: "cancelling",
  Cancelled: "cancelled",
  Waiting: "waiting",
  Interrupted: "interrupted",
  BudgetBlocked: "budget_blocked",
  Accepted: "accepted",
  Unverified: "unverified",
} as const;

export const WriterExecutionStatus = {
  Running: "running",
  Interrupted: "interrupted",
  Completed: "completed",
  Failed: "failed",
} as const;

/** A durable candidate writer generation, including its private workspace and producer identity. */
export type WriterExecution = {
  generation: number;
  invocationId: string;
  root: string;
  status: (typeof WriterExecutionStatus)[keyof typeof WriterExecutionStatus];
  restartCount?: number;
  effectStarted?: boolean;
  observedDigest?: string;
  observationError?: string;
};

export const DecisionKind = {
  ApproveRepair: "approve-repair",
  RetryRepair: "retry-repair",
  Exhaustion: "review-exhausted",
} as const;

export const ExhaustionAction = { Stop: "stop", Replan: "replan" } as const;

/** A decision identifies the parked task and the exact candidate, cause and writer generation. */
export type PendingDecision = {
  token: string;
  candidateDigest: string;
  cause: RepairCause;
  generation: number;
} & (
  | {
      kind: typeof DecisionKind.ApproveRepair | typeof DecisionKind.RetryRepair;
      taskId: TaskId<null>;
    }
  | {
      kind: typeof DecisionKind.Exhaustion;
      taskId: TaskId<Acceptance | null>;
      evidenceDigest: string;
    }
);

/** A native sleeping subscription phase waits for reauthentication on its own private signal. */
export interface PendingAuthentication {
  token: string;
  taskId: TaskId;
  phase: string;
  blocker: SubscriptionBlock;
}
/** The native Run owns admission, writer generations, checks and evidence. Replan records a single charge before a proposal exists. */
export type RunState = {
  admission: Admission;
  workflowTask?: TaskId<Acceptance | null>;
  status: (typeof RunStatus)[keyof typeof RunStatus];
  plan?: Awaited<ReturnType<typeof planTask>>;
  replan?: { invocationId: string; proposal?: Awaited<ReturnType<typeof planTask>> };
  attempts: Attempt[];
  activeCheck?: CheckLaunch;
  cancelledCheck?: CheckLaunch;
  repairs: number;
  repairTask?: TaskId<null>;
  repairCause?: RepairCause;
  repeatedFailure?: RepeatedFailure;
  executions: WriterExecution[];
  implementations: WriterExecution[];
  pending?: PendingDecision;
  authPending?: PendingAuthentication;
  decisions: (PendingDecision & {
    action?: (typeof ExhaustionAction)[keyof typeof ExhaustionAction];
  })[];
  reason?: string;
};

export const Run = defineDoc<{ state: JsonValue; control: PauseRecord | null }>({
  kind: DeliveryDocumentKind,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ state: null, control: null }),
  checkpointWhen: () => true,
});

export const OperatorDecision = defineSignal({
  name: "sdlc.operator-decision",
  version: 1,
  schema: obj({ token: str() }),
});

/** Decodes a trusted versioned document written exclusively by this workflow. */
export function stateOf(value: JsonValue | undefined) {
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

/** Materializes the current authoritative Run document within a native transaction. */
export async function readTransactionalRun(tx: Tx, id: ConversationId) {
  const doc = await tx.doc(Run, id);
  return stateOf(JSON.parse(JSON.stringify(doc.state)) as JsonValue);
}

/** Reads the authoritative generation in a native transaction and rejects stale receipts. */
async function currentRepair(
  tx: Tx,
  id: ConversationId,
  execution: WriterExecution,
  result?: Attempt,
) {
  const state = await readTransactionalRun(tx, id);
  requireRepairWriter(state, execution, result);
  const current = state.executions.at(-1);
  if (!current) {
    throw new Error("Missing Repair execution");
  }
  return { state, current };
}

/** Admits a mutation only while the native transaction still owns the exact Repair generation. */
export async function grantRepairWrite(tx: Tx, id: ConversationId, execution: WriterExecution) {
  await currentRepair(tx, id, execution);
}

/** Commits a Repair receipt only if the current transactional document still grants its generation. */
export async function commitRepair(
  tx: Tx,
  id: ConversationId,
  execution: WriterExecution,
  result: Attempt,
) {
  const { state, current } = await currentRepair(tx, id, execution, result);
  const { first, plan, cause } = requireRepairCause(state);
  const binding = result.candidate.binding;
  if (
    binding.runId !== state.admission.runId ||
    binding.requirementsDigest !== state.admission.requirementsDigest ||
    binding.planDigest !== plan.digest ||
    binding.planInvocationId !== plan.binding.invocationId ||
    binding.parentDigest !== first.candidate.digest ||
    binding.parentInvocationId !== first.candidate.binding.invocationId ||
    binding.repairCauseKind !== cause.kind ||
    binding.repairCauseDigest !== cause.digest
  ) {
    throw new Error("Stale Repair result cause");
  }
  current.status = WriterExecutionStatus.Completed;
  state.attempts.push(result);
  await writeRun(tx, id, state);
}

/** Records the failed Repair generation before the native task ends. */
export async function failRepair(tx: Tx, id: ConversationId, execution: WriterExecution) {
  const { state, current } = await currentRepair(tx, id, execution);
  current.status = WriterExecutionStatus.Failed;
  await writeRun(tx, id, state);
}
/** Rejects an old generation or a result with a producer different from its active workspace. */
export function requireRepairWriter(state: RunState, execution: WriterExecution, result?: Attempt) {
  requireWriter(state.executions.at(-1), execution, "Repair", result);
}

/** Uses the current generation and producer identity to fence new grants and late results. */
export function requireWriter(
  current: WriterExecution | undefined,
  execution: WriterExecution,
  role: string,
  result?: Attempt,
) {
  if (
    current?.status !== WriterExecutionStatus.Running ||
    current.generation !== execution.generation ||
    current.invocationId !== execution.invocationId ||
    current.root !== execution.root ||
    (result &&
      (result.root !== execution.root ||
        result.candidate.binding.invocationId !== execution.invocationId ||
        result.implementation.invocationId !== execution.invocationId))
  ) {
    throw new Error(`Stale ${role} ownership generation or result`);
  }
}
