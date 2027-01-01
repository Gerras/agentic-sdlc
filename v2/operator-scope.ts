import {
  BindingSourceKind,
  type WorkflowDefinition,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";
import { type AcceptedPlan, artifactDigest } from "./bindings.js";
import { DecisionKind, decisionVersion } from "./durable-contract.js";
import { ReviewDecision, type ReviewResult } from "./review.js";
import type { RunState } from "./workflow-state.js";

const gate = { id: "operator-decision", version: decisionVersion };
const decided = "decided";
const request = { type: "operator-request@1" };
const evidence = { type: "operator-evidence@1" };
const placements = [
  { id: DecisionKind.Plan, port: "plan" },
  { id: DecisionKind.Exhaustion, port: "review" },
] as const;

/** A compatible evidence type cannot substitute the other placement's producer. */
export function validateOperatorWorkflow(graph: WorkflowDefinition) {
  const workflow = validateWorkflow(graph, [
    {
      ...gate,
      capabilities: ["operator-decision"],
      inputs: { request, evidence },
      outcomes: { [decided]: { outputs: { decision: { type: "operator-decision@1" } } } },
    },
  ]);
  for (const { id, port } of placements) {
    const entry = workflow.graph.entries.find((item) => item.id === id);
    const scope = entry?.bindings.find((binding) => binding.port === "request")?.source;
    if (scope?.kind !== BindingSourceKind.RunInput || scope.port !== "request") {
      throw new Error(`Invalid operator request for ${id}`);
    }
    const source = entry?.bindings.find((binding) => binding.port === "evidence")?.source;
    if (source?.kind !== BindingSourceKind.EntryInput || source.port !== port) {
      throw new Error(`Invalid operator evidence for ${id}`);
    }
  }
  return workflow;
}

/** Validates both entry paths to the same native decision boundary before dispatch. */
export const operatorWorkflow = validateOperatorWorkflow({
  ...gate,
  runInputs: { request },
  nodes: [{ id: gate.id, stage: gate }],
  entries: placements.map(({ id, port }) => ({
    id,
    to: gate.id,
    inputs: { [port]: evidence },
    bindings: [
      { port: "request", source: { kind: BindingSourceKind.RunInput, port: "request" } },
      { port: "evidence", source: { kind: BindingSourceKind.EntryInput, port } },
    ],
  })),
  transitions: [
    {
      from: gate.id,
      outcome: decided,
      route: {
        kind: WorkflowRouteKind.Terminal,
        status: WorkflowTerminalStatus.Completed,
        exports: ["decision"],
      },
    },
  ],
});

/** Selects the named receipt, including an earlier Plan when verifying a revision's parent. */
function evidenceFor(state: RunState, kind: string, invocationId: string) {
  const entry = operatorWorkflow.graph.entries.find((item) => item.id === kind);
  const source = entry?.bindings.find((binding) => binding.port === "evidence")?.source.port;
  if (source === "plan") {
    const current = state.plan?.accepted;
    return current?.binding.invocationId === invocationId
      ? current
      : state.replan?.previousPlan?.accepted;
  }
  if (source === "review") {
    const review = state.attempts[1]?.review?.result;
    return review?.decision === ReviewDecision.ChangesRequested ? review : undefined;
  }
  throw new Error("Unknown operator placement");
}

/** Binds the shared operator gate to its current producer and the original admitted edit. */
export function operatorScope<
  Kind extends typeof DecisionKind.Plan | typeof DecisionKind.Exhaustion,
>(state: RunState, kind: Kind, token: string, result: AcceptedPlan | ReviewResult) {
  const { admission, workflowTask } = state;
  const producer = result.binding;
  const expected = evidenceFor(state, kind, producer.invocationId);
  const enabled =
    kind === DecisionKind.Plan ? admission.awaitPlanApproval : admission.awaitExhaustionDecision;
  if (
    !enabled ||
    admission.pilot ||
    !workflowTask ||
    !token ||
    !expected ||
    artifactDigest(expected) !== artifactDigest(result) ||
    !producer.invocationId ||
    producer.runId !== admission.runId ||
    producer.requirementsDigest !== admission.requirementsDigest
  ) {
    throw new Error("Invalid operator request or producer");
  }
  return {
    version: operatorWorkflow.graph.version,
    kind,
    token,
    taskId: workflowTask,
    runId: admission.runId,
    base: admission.base,
    task: admission.task.id,
    scope: admission.task.writeScope,
  } as const;
}
