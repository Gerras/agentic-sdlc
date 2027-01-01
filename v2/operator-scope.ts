import type { Invocation } from "./bindings.js";
import { DecisionKind, decisionVersion } from "./durable-contract.js";
import type { RunState } from "./workflow-state.js";

/** Binds the shared operator gate to its current producer and the original admitted edit. */
export function operatorScope<
  Kind extends typeof DecisionKind.Plan | typeof DecisionKind.Exhaustion,
>(state: RunState, kind: Kind, token: string, producer: Invocation) {
  const { admission, workflowTask } = state;
  const enabled =
    kind === DecisionKind.Plan ? admission.awaitPlanApproval : admission.awaitExhaustionDecision;
  if (
    !enabled ||
    admission.pilot ||
    !workflowTask ||
    !token ||
    !producer.invocationId ||
    producer.runId !== admission.runId ||
    producer.requirementsDigest !== admission.requirementsDigest
  ) {
    throw new Error("Invalid operator request or producer");
  }
  return {
    version: decisionVersion,
    kind,
    token,
    taskId: workflowTask,
    runId: admission.runId,
    base: admission.base,
    task: admission.task.id,
    scope: admission.task.writeScope,
  } as const;
}
