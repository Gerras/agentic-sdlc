import {
  BindingSourceKind,
  freezeWorkflowData,
  type PortBinding,
  type TerminalRoute,
  type WorkflowDefinition,
  type WorkflowEntry,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "./definition.js";
import {
  DeliveryArtifactType,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
  deliveryStageVersion,
} from "./delivery-contracts.js";

export * from "./delivery-contracts.js";

export const deliveryWorkflowId = "delivery";
export const deliveryLegacyWorkflowVersion = 1;
export const deliveryWorkflowVersion = 2;
const routineRepairLimit = 1;

export const DeliveryEntry = { Plan: "plan", Import: "import" } as const;

function binding(port: string, kind: BindingSourceKind, source = port): PortBinding {
  return { port, source: { kind, port: source } };
}

const planFromInvocation = binding(DeliveryPort.Plan, BindingSourceKind.InvocationInput);
const candidateFromInvocation = binding(DeliveryPort.Candidate, BindingSourceKind.InvocationInput);
const feedbackFromResult = binding(
  DeliveryPort.Feedback,
  BindingSourceKind.ResultOutput,
  DeliveryPort.Findings,
);

export const deliveryRepairContract = freezeWorkflowData({
  from: DeliveryNode.Review,
  outcome: DeliveryOutcome.ChangesRequested,
  to: DeliveryNode.Implement,
  loopId: "repair",
  requirementsPort: DeliveryPort.Requirements,
  candidateBinding: candidateFromInvocation,
  findingsBinding: feedbackFromResult,
  bindings: [candidateFromInvocation, feedbackFromResult, planFromInvocation],
});

type DeliveryConnection = {
  readonly from: string;
  readonly outcome: string;
  readonly to: string;
  readonly bindings: readonly PortBinding[];
};

// These requirements are trusted independently of any proposed graph.
export const deliveryConnections: readonly DeliveryConnection[] = freezeWorkflowData([
  {
    from: DeliveryNode.Plan,
    outcome: DeliveryOutcome.Planned,
    to: DeliveryNode.Implement,
    bindings: [binding(DeliveryPort.Plan, BindingSourceKind.ResultOutput)],
  },
  {
    from: DeliveryNode.Implement,
    outcome: DeliveryOutcome.Implemented,
    to: DeliveryNode.Verify,
    bindings: [planFromInvocation, binding(DeliveryPort.Candidate, BindingSourceKind.ResultOutput)],
  },
  {
    from: DeliveryNode.Verify,
    outcome: DeliveryOutcome.Passed,
    to: DeliveryNode.Review,
    bindings: [
      planFromInvocation,
      candidateFromInvocation,
      binding(DeliveryPort.Evidence, BindingSourceKind.ResultOutput),
    ],
  },
  {
    from: DeliveryNode.Review,
    outcome: DeliveryOutcome.Approved,
    to: DeliveryNode.Accept,
    bindings: [
      planFromInvocation,
      candidateFromInvocation,
      binding(DeliveryPort.Evidence, BindingSourceKind.InvocationInput),
      binding(DeliveryPort.Approval, BindingSourceKind.ResultOutput),
    ],
  },
  deliveryRepairContract,
]);

export const deliveryEntries: readonly WorkflowEntry[] = freezeWorkflowData([
  { id: DeliveryEntry.Plan, to: DeliveryNode.Plan, inputs: {}, bindings: [] },
  {
    id: DeliveryEntry.Import,
    to: DeliveryNode.Implement,
    inputs: { [DeliveryPort.ImportedPlan]: { type: DeliveryArtifactType.Plan } },
    bindings: [binding(DeliveryPort.Plan, BindingSourceKind.EntryInput, DeliveryPort.ImportedPlan)],
  },
]);

const blocked: TerminalRoute = {
  kind: WorkflowRouteKind.Terminal,
  status: WorkflowTerminalStatus.Blocked,
};
const escalated: TerminalRoute = {
  kind: WorkflowRouteKind.Terminal,
  status: WorkflowTerminalStatus.Escalated,
};

export const deliveryCompletion = freezeWorkflowData({
  from: DeliveryNode.Accept,
  outcome: DeliveryOutcome.Accepted,
});

export const deliveryWorkflow: WorkflowDefinition = freezeWorkflowData({
  id: deliveryWorkflowId,
  version: deliveryWorkflowVersion,
  runInputs: { [DeliveryPort.Requirements]: { type: DeliveryArtifactType.Requirements } },
  nodes: Object.values(DeliveryNode).map((id) => ({
    id,
    stage: { id, version: deliveryStageVersion },
    bindings: [binding(DeliveryPort.Requirements, BindingSourceKind.RunInput)],
  })),
  entries: deliveryEntries,
  loops: [
    {
      id: deliveryRepairContract.loopId,
      header: DeliveryNode.Implement,
      members: [DeliveryNode.Implement, DeliveryNode.Verify, DeliveryNode.Review],
      limit: { maxTraversals: routineRepairLimit, exhausted: escalated },
    },
  ],
  transitions: [
    ...deliveryConnections.map(({ from, outcome, to, bindings }) => ({
      from,
      outcome,
      route: {
        kind: WorkflowRouteKind.Stage,
        to,
        bindings,
        ...(outcome === DeliveryOutcome.ChangesRequested
          ? { backEdge: deliveryRepairContract.loopId }
          : {}),
      },
    })),
    { from: DeliveryNode.Plan, outcome: DeliveryOutcome.Blocked, route: blocked },
    { from: DeliveryNode.Implement, outcome: DeliveryOutcome.Blocked, route: blocked },
    { from: DeliveryNode.Verify, outcome: DeliveryOutcome.Failed, route: blocked },
    { from: DeliveryNode.Verify, outcome: DeliveryOutcome.Inconclusive, route: blocked },
    { from: DeliveryNode.Review, outcome: DeliveryOutcome.Blocked, route: blocked },
    { from: DeliveryNode.Accept, outcome: DeliveryOutcome.Blocked, route: blocked },
    {
      ...deliveryCompletion,
      route: { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Delivered },
    },
  ],
});
