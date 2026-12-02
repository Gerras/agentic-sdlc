import { freezeWorkflowData, type WorkflowDefinition } from "./definition.js";
import { deliveryStages } from "./delivery.js";
import { validateDeliveryObligations } from "./delivery-obligations.js";
import { type StageContract, validateRegistry } from "./registry.js";
import { validatePaths } from "./validate-paths.js";
import { indexWorkflow, validateCycles } from "./workflow-index.js";
import { validateLoopTopology } from "./workflow-loops.js";

export type PinnedWorkflow = {
  readonly graph: WorkflowDefinition;
  readonly stages: readonly StageContract[];
};

export function validateWorkflow(
  graph: WorkflowDefinition,
  stages: readonly StageContract[] = deliveryStages,
): PinnedWorkflow {
  const { graph: capturedGraph, stages: capturedStages } = structuredClone({ graph, stages });
  validateRegistry(capturedStages);
  const index = indexWorkflow(capturedGraph, capturedStages);
  validateLoopTopology(capturedGraph, index);
  validateCycles(capturedGraph, index);
  validatePaths(capturedGraph, index);
  validateDeliveryObligations(capturedGraph, index);

  const used = [...new Set([...index.values()].map(({ stage }) => stage))];
  return freezeWorkflowData({ graph: capturedGraph, stages: used });
}
