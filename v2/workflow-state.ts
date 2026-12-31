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
import { requireArchitecture, type reviewArchitecture } from "./architecture.js";
import type { Attempt } from "./attempt.js";
import type { PauseRecord } from "./control.js";
import type { CriticalAction, CriticalRequest } from "./critical.js";
import type { planTask } from "./delivery.js";
import type { CheckLaunch } from "./durable-check.js";
import {
  type DecisionKind,
  DeliveryDocumentKind,
  decisionVersion,
  type ExhaustionAction,
} from "./durable-contract.js";
import type { DeliveryResult } from "./durable-result.js";
import type { ExhaustionRequest } from "./exhaustion.js";
import type { DeliveryInputs } from "./invoke.js";
import type { PendingAuthentication } from "./pilot-auth.js";
import type { PlanAction, PlanRequest } from "./plan-choice.js";
import { type RepairCause, requireRepairCause } from "./repair-cause.js";
import type { RepeatedFailure } from "./repeated-failure.js";
import type { Replan } from "./replan.js";
import type { RiskEscalation } from "./risk.js";

/** The admitted immutable delivery context and selected local SDK profile. */
export type Admission = Omit<
  DeliveryInputs,
  "pi" | "budget" | "grantWrite" | "stopWriter" | "activity"
> & {
  change: string;
  requestKey: string;
  startFingerprint: string;
  storeIdentity: string;
  profile: string;
  model: string;
  modelDigest?: string;
  awaitRepairApproval: boolean;
  awaitPlanApproval?: true;
  planningOnly?: true;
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
  Planned: "planned",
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
  taskId?: string;
  prerequisiteDigest?: string;
  invocationId: string;
  root: string;
  status: (typeof WriterExecutionStatus)[keyof typeof WriterExecutionStatus];
  restartCount?: number;
  effectStarted?: boolean;
  observedDigest?: string;
  observationError?: string;
};

export { DecisionKind, decisionVersion, ExhaustionAction } from "./durable-contract.js";

/** A candidate decision binds the parked task, failure and writer generation. */
export type CandidateDecision = {
  token: string;
  candidateDigest: string;
  cause: RepairCause;
  generation: number;
  kind: typeof DecisionKind.ApproveRepair | typeof DecisionKind.RetryRepair;
  taskId: TaskId<null>;
};

/** A decision is either about a proposed edit or a candidate already produced. */
export type PendingDecision = CandidateDecision | CriticalRequest | PlanRequest | ExhaustionRequest;
/** The native Run owns admission, writer generations, checks and evidence. Replan records a single charge before a proposal exists. */
export type RunState = {
  admission: Admission;
  workflowTask?: TaskId<DeliveryResult>;
  status: (typeof RunStatus)[keyof typeof RunStatus];
  architecture?: Awaited<ReturnType<typeof reviewArchitecture>>;
  plan?: Awaited<ReturnType<typeof planTask>>;
  replan?: Replan;
  prerequisite?: Attempt;
  attempts: Attempt[];
  activeCheck?: CheckLaunch;
  cancelledCheck?: CheckLaunch;
  repairs: number;
  repairTask?: TaskId<null>;
  repairCause?: RepairCause;
  repeatedFailure?: RepeatedFailure;
  escalation?: RiskEscalation;
  executions: WriterExecution[];
  implementations: WriterExecution[];
  pending?: PendingDecision;
  authPending?: PendingAuthentication;
  decisions: (PendingDecision & {
    feedback?: string;
    action?: (typeof ExhaustionAction)[keyof typeof ExhaustionAction] | CriticalAction | PlanAction;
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
  version: decisionVersion,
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
  // Run evidence contains only JSON data. Serialization omits optional undefined fields.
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
  requireArchitecture(state);
  return { state, current: requireWriter(state.executions.at(-1), execution, "Repair", result) };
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
/** Returns the current writer only when its generation and producer fence grants and late results. */
export function requireWriter(
  current: WriterExecution | undefined,
  execution: WriterExecution,
  role: string,
  result?: Attempt,
) {
  if (
    current?.status !== WriterExecutionStatus.Running ||
    current.generation !== execution.generation ||
    current.taskId !== execution.taskId ||
    current.prerequisiteDigest !== execution.prerequisiteDigest ||
    current.invocationId !== execution.invocationId ||
    current.root !== execution.root ||
    (result &&
      (result.root !== execution.root ||
        result.candidate.binding.taskId !== execution.taskId ||
        result.candidate.binding.prerequisiteDigest !== execution.prerequisiteDigest ||
        result.candidate.binding.invocationId !== execution.invocationId ||
        result.implementation.invocationId !== execution.invocationId))
  ) {
    throw new Error(`Stale ${role} ownership generation or result`);
  }
  return current;
}
