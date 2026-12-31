import { randomUUID } from "node:crypto";
import type { PhaseHandler } from "@earendil-works/pi-durable";
import { PolicyAction, projectPolicy, RiskLevel } from "../src/controller/policy/routing.js";
import { artifactDigest } from "./bindings.js";
import { digest } from "./candidate.js";
import { SignalKind, TaskStatus } from "./durable-contract.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import type { DeliveryResult } from "./durable-result.js";
import { finished } from "./durable-result.js";
import { requireAdmissionRisk } from "./risk.js";
import {
  DecisionKind,
  OperatorDecision,
  type RunState,
  RunStatus,
  readTransactionalRun,
  writeRun,
} from "./workflow-state.js";

export const CriticalAction = { Approve: "approve", Stop: "stop" } as const;
/** The developer can release this edit or stop this run. */
export type CriticalAction = (typeof CriticalAction)[keyof typeof CriticalAction];

/** Uses the existing policy approval key for the exact admitted task and revision. */
function requestFor(state: RunState, token: string) {
  const { admission, workflowTask } = state;
  const { task, risk, requirementsDigest, base, original, runId } = admission;
  requireAdmissionRisk(admission);
  const policy = projectPolicy(
    {
      runId,
      manifestDigest: requirementsDigest,
      policy: risk.policy,
      tasks: [task],
      initialTaskIds: [task.id],
    },
    [],
  ).tasks[0];
  const edit = policy?.approvalRequest;
  if (
    !token ||
    !workflowTask ||
    admission.pilot ||
    policy?.risk !== RiskLevel.Critical ||
    edit?.action !== PolicyAction.Edit
  ) {
    throw new Error("Invalid critical edit request");
  }
  return {
    kind: DecisionKind.Critical,
    token,
    taskId: workflowTask,
    runId,
    task: task.id,
    base,
    original,
    requirementsDigest,
    edit,
  } as const;
}

/** Private scoped request recorded in the native document and sleeping checkpoint. */
export type CriticalRequest = ReturnType<typeof requestFor>;

/** Shows edit guidance only while actionable and preserves an explicit refusal. */
export function editHandoff(state: RunState, fallback: string | undefined) {
  if (
    state.status === RunStatus.Paused ||
    state.status === RunStatus.Cancelling ||
    state.status === RunStatus.Cancelled
  ) {
    return undefined;
  }
  if (state.pending?.kind === DecisionKind.Critical) {
    return "Developer: inspect the critical edit scope and revision in the private report.";
  }
  const decision = state.decisions[0];
  if (decision?.kind === DecisionKind.Critical && decision.action === CriticalAction.Stop) {
    return "Developer declined the critical edit.";
  }
  return fallback;
}

/** Parks before opening any model session or creating a writer. */
export function parkCritical(state: RunState) {
  const pending = requestFor(state, randomUUID());
  state.pending = pending;
  state.status = RunStatus.Waiting;
  return {
    status: TaskStatus.Sleeping,
    signals: [OperatorDecision.key(pending.token)],
    checkpoint: { phase: "critical", pending },
  } as const;
}

/** Checks the private request against current evidence and the native checkpoint on both sides of signaling. */
export function requireCriticalDecision(
  state: RunState,
  pending: CriticalRequest,
  decision: string,
  checkpoint: unknown,
) {
  const action = Object.values(CriticalAction).find(
    (choice) => decision === `${choice}:${pending.token}`,
  );
  if (
    !action ||
    state.status !== RunStatus.Waiting ||
    state.escalation ||
    state.decisions.length > 0 ||
    state.architecture ||
    state.plan ||
    state.attempts.length > 0 ||
    artifactDigest(state.pending ?? null) !== artifactDigest(pending) ||
    artifactDigest(checkpoint) !== artifactDigest({ phase: "critical", pending }) ||
    artifactDigest(requestFor(state, pending.token)) !== artifactDigest(pending) ||
    digest(state.admission.root) !== pending.original
  ) {
    throw new Error("Incompatible or stale critical edit decision");
  }
  return action;
}

/** Releases only the original approved request and rejects a stale decision on recovery. */
export function requireCriticalApproval(state: RunState) {
  const approval = state.decisions[0];
  if (
    approval?.kind !== DecisionKind.Critical ||
    state.decisions.slice(1).some((item) => item.kind === DecisionKind.Critical) ||
    approval.action !== CriticalAction.Approve ||
    artifactDigest(approval) !==
      artifactDigest({ ...requestFor(state, approval.token), action: CriticalAction.Approve })
  ) {
    throw new Error("Missing current critical edit approval");
  }
  return artifactDigest(approval);
}

/** Commits the operator choice with its one successor, or stops without dispatch. */
export const resolveCritical: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "critical" }>,
  DeliveryPhase,
  DeliveryResult,
  object
> = async (task, runtime, context) => {
  const { pending } = task.state.checkpoint;
  const signal = await runtime.readSignal(OperatorDecision, pending.token, context);
  if (signal?.kind !== SignalKind.Value || task.id !== pending.taskId) {
    throw new Error("Missing critical edit decision");
  }
  await runtime.commit(async (tx) => {
    const state = await readTransactionalRun(tx, runtime.conversationId);
    const action = requireCriticalDecision(
      state,
      pending,
      signal.value.token,
      task.state.checkpoint,
    );
    state.decisions.push({ ...pending, action });
    delete state.pending;
    state.status = RunStatus.Running;
    const next =
      action === CriticalAction.Stop
        ? finished(state, null, "Developer declined the critical edit.")
        : ({
            status: TaskStatus.Running,
            checkpoint: { phase: "plan", criticalKey: requireCriticalApproval(state) },
          } as const);
    await writeRun(tx, runtime.conversationId, state);
    return next;
  }, context);
};
