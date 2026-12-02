import {
  BindingSourceKind,
  type WorkflowDefinition,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../../src/controller/workflow/definition.js";
import {
  DeliveryArtifactType,
  DeliveryOutcome,
  DeliveryPort,
} from "../../src/controller/workflow/delivery.js";
import { validateWorkflow } from "../../src/controller/workflow/validate.js";

export const savedPlannerId = "saved-planner";
export const unexportedPlanPort = "alternatePlan";

export function completedPlanningWorkflow() {
  const stage = { id: savedPlannerId, version: 1 };
  const unsuccessful = { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Blocked };
  const graph: WorkflowDefinition = {
    id: "plan-checkpoint",
    version: 1,
    runInputs: { [DeliveryPort.Requirements]: { type: DeliveryArtifactType.Requirements } },
    nodes: [
      {
        id: savedPlannerId,
        stage,
        bindings: [
          {
            port: DeliveryPort.Requirements,
            source: { kind: BindingSourceKind.RunInput, port: DeliveryPort.Requirements },
          },
        ],
      },
    ],
    entries: [{ id: "start", to: savedPlannerId, inputs: {}, bindings: [] }],
    transitions: [
      {
        from: savedPlannerId,
        outcome: DeliveryOutcome.Planned,
        route: {
          kind: WorkflowRouteKind.Terminal,
          status: WorkflowTerminalStatus.Completed,
          exports: [DeliveryPort.Plan],
        },
      },
      { from: savedPlannerId, outcome: DeliveryOutcome.Blocked, route: unsuccessful },
      { from: savedPlannerId, outcome: DeliveryOutcome.Inconclusive, route: unsuccessful },
    ],
  };
  const plan = { type: DeliveryArtifactType.Plan };
  const draft = { outputs: { [DeliveryPort.Plan]: { ...plan, required: false } } } as const;
  return validateWorkflow(graph, [
    {
      ...stage,
      inputs: graph.runInputs,
      outcomes: {
        [DeliveryOutcome.Planned]: {
          outputs: {
            [DeliveryPort.Plan]: plan,
            [unexportedPlanPort]: { ...plan, required: false },
          },
        },
        [DeliveryOutcome.Blocked]: draft,
        [DeliveryOutcome.Inconclusive]: draft,
      },
      capabilities: [],
    },
  ]);
}
