import { isDeepStrictEqual } from "node:util";
import {
  BindingSourceKind,
  type PortBinding,
  type WorkflowDefinition,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "./definition.js";
import {
  DeliveryNode,
  DeliveryPort,
  deliveryCompletion,
  deliveryConnections,
  deliveryEntries,
  deliveryLegacyWorkflowVersion,
  deliveryRepairContract,
  deliveryStages,
  deliveryStageVersion,
  deliveryWorkflowId,
  deliveryWorkflowVersion,
} from "./delivery.js";
import { stageContract } from "./registry.js";
import { bindingSourceName } from "./validate-paths.js";
import { edgeName, type WorkflowIndex, workflowNode } from "./workflow-index.js";

function requireBindings(
  label: string,
  actual: readonly PortBinding[],
  expected: readonly PortBinding[],
): void {
  for (const required of expected) {
    const matches = actual.some(
      ({ port, source }) =>
        port === required.port &&
        source.kind === required.source.kind &&
        source.port === required.source.port,
    );
    if (!matches) {
      throw new Error(
        `${label}: input ${required.port} requires binding from ${bindingSourceName(required)}`,
      );
    }
  }
}

export function validateDeliveryObligations(graph: WorkflowDefinition, index: WorkflowIndex): void {
  const isDelivery = graph.id === deliveryWorkflowId;
  for (const edge of graph.transitions) {
    if (
      edge.route.kind === WorkflowRouteKind.Terminal &&
      edge.route.status === WorkflowTerminalStatus.Delivered &&
      (!isDelivery ||
        edge.from !== deliveryCompletion.from ||
        edge.outcome !== deliveryCompletion.outcome)
    ) {
      throw new Error(
        `Workflow edge ${edgeName(edge)} can deliver only through registered acceptance`,
      );
    }
  }
  if (!isDelivery) {
    return;
  }
  const legacy = graph.version === deliveryLegacyWorkflowVersion;
  if (!legacy && graph.version !== deliveryWorkflowVersion) {
    throw new Error(`Unregistered delivery workflow version ${graph.version}`);
  }
  if (!legacy && graph.loops === undefined) {
    throw new Error("Delivery requires a declared repair loop");
  }
  if (legacy && graph.loops !== undefined) {
    throw new Error("Legacy delivery does not support declared loops");
  }

  const deliveryNodes = new Set<string>(Object.values(DeliveryNode));
  const requirements = DeliveryPort.Requirements;
  const requirementsBinding: PortBinding = {
    port: requirements,
    source: { kind: BindingSourceKind.RunInput, port: requirements },
  };
  for (const id of deliveryNodes) {
    const { node, stage } = workflowNode(index, id);
    const expected = stageContract(deliveryStages, { id, version: deliveryStageVersion });
    if (!isDeepStrictEqual(stage, expected)) {
      throw new Error(
        `Delivery node ${id} requires the built-in ${id}@${deliveryStageVersion} contract`,
      );
    }
    requireBindings(`Node ${id}`, node.bindings ?? [], [requirementsBinding]);
  }

  for (const expected of deliveryEntries) {
    const actual = graph.entries.find(({ id }) => id === expected.id);
    if (actual?.to !== expected.to) {
      throw new Error(`Delivery entry ${expected.id} must enter ${expected.to}`);
    }
    requireBindings(`Entry ${actual.id} -> ${actual.to}`, actual.bindings, expected.bindings);
  }
  for (const entry of graph.entries) {
    if (deliveryNodes.has(entry.to) && !deliveryEntries.some(({ id }) => id === entry.id)) {
      throw new Error(`Entry ${entry.id} bypasses a delivery prerequisite at node ${entry.to}`);
    }
  }

  for (const expected of deliveryConnections) {
    const { stage, outgoing } = workflowNode(index, expected.from);
    const route = outgoing.get(expected.outcome)?.route;
    const label = `Edge ${expected.from}.${expected.outcome} -> ${expected.to}`;
    if (route?.kind !== WorkflowRouteKind.Stage || route.to !== expected.to) {
      throw new Error(`${label} is required by the delivery workflow`);
    }
    requireBindings(label, route.bindings, expected.bindings);
    for (const binding of expected.bindings) {
      const { source } = binding;
      const ports =
        source.kind === BindingSourceKind.ResultOutput
          ? stage.outcomes[expected.outcome]?.outputs
          : stage.inputs;
      if (ports?.[source.port]?.required === false) {
        throw new Error(
          `${label}: input ${binding.port} requires a guaranteed source ${bindingSourceName(binding)}`,
        );
      }
    }
    if (expected === deliveryRepairContract) {
      if (legacy && route.limit === undefined) {
        throw new Error(`${label} requires a traversal limit`);
      }
      if (!legacy && route.backEdge !== deliveryRepairContract.loopId) {
        throw new Error(
          `${label} requires a back edge owned by loop ${deliveryRepairContract.loopId}`,
        );
      }
    }
  }
  for (const edge of graph.transitions) {
    const route = edge.route;
    if (
      route.kind === WorkflowRouteKind.Stage &&
      deliveryNodes.has(route.to) &&
      !deliveryConnections.some(
        ({ from, outcome, to }) =>
          from === edge.from && outcome === edge.outcome && to === route.to,
      )
    ) {
      throw new Error(
        `Edge ${edgeName(edge)} bypasses a delivery prerequisite at node ${route.to}`,
      );
    }
  }
  const { from, outcome } = deliveryCompletion;
  const terminal = workflowNode(index, from).outgoing.get(outcome)?.route;
  if (
    terminal?.kind !== WorkflowRouteKind.Terminal ||
    terminal.status !== WorkflowTerminalStatus.Delivered
  ) {
    throw new Error(`Delivery requires ${from}.${outcome} to conclude delivery`);
  }
}
