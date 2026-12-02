import { resolveDispatchBinding, resolveDispatchPath } from "./dispatch-path.js";
import { checkPorts, requireStage, sameAttempt } from "./dispatch-records.js";
import { validateReviewHandoff } from "./dispatch-review.js";
import {
  type DispatchAttemptIdentity,
  type DispatchReader,
  type DispatchRunState,
  DispatchSelectionKind,
  type SealedDispatchArtifact,
} from "./dispatch-state.js";
import {
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
  stageMessageVersion,
} from "./messages.js";

export interface PreparedDispatch {
  readonly invocation: StageInvocation;
  readonly cause?: DispatchAttemptIdentity;
}

/** Bind a pending attempt from the controller's pinned workflow and causal records. */
export async function prepareWorkflowDispatch(
  requested: DispatchAttemptIdentity,
  state: DispatchRunState,
  reader: DispatchReader,
): Promise<PreparedDispatch> {
  if (!sameAttempt(requested, state.active)) {
    throw new Error("Dispatch request does not match the active workflow attempt");
  }
  const { graph, stages } = state.workflow;
  const { runId, nodeId, attemptId } = state.active;
  const node = graph.nodes.find(({ id }) => id === nodeId);
  if (node === undefined) {
    throw new Error(`Active workflow node "${nodeId}" is missing`);
  }
  const stage = requireStage(stages, node.stage, `Active node "${nodeId}"`);
  const path = await resolveDispatchPath(state, reader);
  const inputs = new Map<string, SealedDispatchArtifact>();
  const bound = new Set<string>();
  for (const binding of [...(node.bindings ?? []), ...path.bindings]) {
    const { port } = binding;
    const declaration = Object.hasOwn(stage.inputs, port) ? stage.inputs[port] : undefined;
    if (declaration === undefined || bound.has(port)) {
      throw new Error(`Dispatch "${nodeId}" port "${port}" has an undeclared or competing binding`);
    }
    bound.add(port);
    const resolved = await resolveDispatchBinding(state, reader, path, binding, declaration.type);
    if (resolved !== undefined) {
      inputs.set(port, resolved);
    }
  }
  const invocation = readStageMessage({
    version: stageMessageVersion,
    message: StageMessageKind.Invoke,
    runId,
    nodeId,
    attemptId,
    inputs: Object.fromEntries([...inputs].map(([port, { ref }]) => [port, ref])),
  });
  if (invocation.message !== StageMessageKind.Invoke) {
    throw new Error("Prepared dispatch did not produce an invocation");
  }
  checkPorts(stage.inputs, invocation.inputs, `Dispatch "${nodeId}"`);
  await validateReviewHandoff(state, reader, path, inputs);
  if (path.kind === DispatchSelectionKind.Entry) {
    return { invocation };
  }
  const origin = path.accepted.invocation;
  const cause = Object.freeze({
    runId: origin.runId,
    nodeId: origin.nodeId,
    attemptId: origin.attemptId,
  });
  return { invocation, cause };
}
