import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../intake/openspec.js";
import {
  BindingSourceKind,
  type WorkflowDefinition,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "./definition.js";
import { deliveryWorkflow } from "./delivery.js";
import { validateWorkflow } from "./validate.js";

function list(value: unknown, matches: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(matches);
}

function stageRef(value: unknown): boolean {
  return isRecord(value) && typeof value.id === "string" && typeof value.version === "number";
}

function ports(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (port) =>
        isRecord(port) &&
        typeof port.type === "string" &&
        (!Object.hasOwn(port, "required") || port.required === false),
    )
  );
}

function bindings(value: unknown): boolean {
  return list(value, (binding) => {
    if (!isRecord(binding) || typeof binding.port !== "string" || !isRecord(binding.source)) {
      return false;
    }
    const source = binding.source;
    return (
      typeof source.port === "string" &&
      Object.values(BindingSourceKind).some((kind) => kind === source.kind)
    );
  });
}

function terminal(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.kind === WorkflowRouteKind.Terminal &&
    Object.values(WorkflowTerminalStatus).some((status) => status === value.status) &&
    (!Object.hasOwn(value, "exports") ||
      (value.status === WorkflowTerminalStatus.Completed &&
        list(value.exports, (port) => typeof port === "string")))
  );
}

function route(value: unknown): boolean {
  if (!isRecord(value) || value.kind !== WorkflowRouteKind.Stage) {
    return terminal(value);
  }
  const limit = value.limit;
  return (
    typeof value.to === "string" &&
    bindings(value.bindings) &&
    (limit === undefined ||
      (isRecord(limit) && typeof limit.maxTraversals === "number" && terminal(limit.exhausted)))
  );
}

function node(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    stageRef(value.stage) &&
    (value.bindings === undefined || bindings(value.bindings))
  );
}

function entry(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.to === "string" &&
    ports(value.inputs) &&
    bindings(value.bindings)
  );
}

function transition(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.from === "string" &&
    typeof value.outcome === "string" &&
    route(value.route)
  );
}

function isStoredGraph(value: unknown): value is WorkflowDefinition {
  return (
    isRecord(value) &&
    stageRef(value) &&
    ports(value.runInputs) &&
    list(value.nodes, node) &&
    list(value.entries, entry) &&
    list(value.transitions, transition)
  );
}

function requireSupportedPin(
  value: unknown,
): asserts value is { readonly graph: WorkflowDefinition; readonly stages?: unknown } {
  if (
    !isRecord(value) ||
    !isStoredGraph(value.graph) ||
    value.graph.id !== deliveryWorkflow.id ||
    value.graph.version !== deliveryWorkflow.version
  ) {
    throw new Error("Expected a supported delivery workflow pin from run intake");
  }
}

/** Intake can only admit pins that can be recovered from the JSON ledger. */
export function pinDeliveryWorkflow(graph: WorkflowDefinition) {
  const pinned = validateWorkflow(graph);
  let stored: unknown;
  try {
    stored = JSON.parse(JSON.stringify(pinned));
  } catch (cause) {
    throw new Error("The workflow pin must be losslessly representable as JSON", { cause });
  }
  if (!isDeepStrictEqual(stored, pinned)) {
    throw new Error("The workflow pin must be losslessly representable as JSON");
  }
  requireSupportedPin(stored);
  return pinned;
}

/** Restore the sealed edges, and require the installed handlers' contracts to match the pin. */
export function restoreDeliveryWorkflow(value: unknown) {
  requireSupportedPin(value);
  const pinned = validateWorkflow(value.graph);
  if (!isDeepStrictEqual(value.stages, pinned.stages)) {
    throw new Error("Installed stage contracts differ from the versions sealed at intake");
  }
  return pinned;
}
