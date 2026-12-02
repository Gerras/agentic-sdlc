import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../intake/openspec.js";
import {
  BindingSourceKind,
  type WorkflowDefinition,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "./definition.js";
import {
  deliveryLegacyWorkflowVersion,
  deliveryWorkflowId,
  deliveryWorkflowVersion,
} from "./delivery.js";
import type { LegacyDeliveryGraph } from "./legacy-delivery.js";
import { validateWorkflow } from "./validate.js";

type StoredDeliveryGraph =
  | LegacyDeliveryGraph
  | (WorkflowDefinition & { readonly version: typeof deliveryWorkflowVersion });

function list(value: unknown, matches: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(matches);
}

function stringItem(value: unknown): boolean {
  return typeof value === "string";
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

function terminal(value: unknown, structured: boolean): boolean {
  return (
    isRecord(value) &&
    value.kind === WorkflowRouteKind.Terminal &&
    (!structured || (!Object.hasOwn(value, "backEdge") && !Object.hasOwn(value, "limit"))) &&
    Object.values(WorkflowTerminalStatus).some((status) => status === value.status) &&
    (!Object.hasOwn(value, "exports") ||
      (value.status === WorkflowTerminalStatus.Completed && list(value.exports, stringItem)))
  );
}

function traversalLimit(value: unknown, structured: boolean): boolean {
  return (
    isRecord(value) &&
    typeof value.maxTraversals === "number" &&
    terminal(value.exhausted, structured)
  );
}

function loop(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.header === "string" &&
    list(value.members, stringItem) &&
    traversalLimit(value.limit, true)
  );
}

function route(value: unknown, structured: boolean): boolean {
  if (!isRecord(value) || value.kind !== WorkflowRouteKind.Stage) {
    return terminal(value, structured);
  }
  if (typeof value.to !== "string" || !bindings(value.bindings)) {
    return false;
  }
  if (!structured) {
    return value.limit === undefined || traversalLimit(value.limit, false);
  }
  return (
    !Object.hasOwn(value, "limit") &&
    (!Object.hasOwn(value, "backEdge") || typeof value.backEdge === "string")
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

function transition(value: unknown, structured: boolean): boolean {
  return (
    isRecord(value) &&
    typeof value.from === "string" &&
    typeof value.outcome === "string" &&
    route(value.route, structured)
  );
}

function isStoredDeliveryGraph(value: unknown): value is StoredDeliveryGraph {
  if (!isRecord(value) || value.id !== deliveryWorkflowId) {
    return false;
  }
  const structured = value.version === deliveryWorkflowVersion;
  return (
    (structured || value.version === deliveryLegacyWorkflowVersion) &&
    (!structured || list(value.loops, loop)) &&
    ports(value.runInputs) &&
    list(value.nodes, node) &&
    list(value.entries, entry) &&
    list(value.transitions, (item) => transition(item, structured))
  );
}

function requireSupportedPin(
  value: unknown,
): asserts value is { readonly graph: StoredDeliveryGraph; readonly stages?: unknown } {
  if (!isRecord(value) || !isStoredDeliveryGraph(value.graph)) {
    throw new Error("Expected a supported delivery workflow pin from run intake");
  }
}

/** Intake can only admit pins that can be recovered from the JSON ledger. */
export function pinDeliveryWorkflow(graph: WorkflowDefinition) {
  if (graph.version !== deliveryWorkflowVersion) {
    throw new Error(
      `New starts require a delivery workflow pin at version ${deliveryWorkflowVersion}`,
    );
  }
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
