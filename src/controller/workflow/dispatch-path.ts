import { BindingSourceKind, type PortBinding, WorkflowRouteKind } from "./definition.js";
import { type AcceptedAttempt, readAccepted, readSealedArtifact } from "./dispatch-records.js";
import {
  type DispatchReader,
  type DispatchRunState,
  DispatchSelectionKind,
  type SealedDispatchArtifact,
} from "./dispatch-state.js";

export type DispatchPath =
  | {
      readonly kind: typeof DispatchSelectionKind.Entry;
      readonly entryId: string;
      readonly bindings: readonly PortBinding[];
    }
  | {
      readonly kind: typeof DispatchSelectionKind.Transition;
      readonly accepted: AcceptedAttempt;
      readonly bindings: readonly PortBinding[];
    };

export async function resolveDispatchPath(
  state: DispatchRunState,
  reader: DispatchReader,
): Promise<DispatchPath> {
  const { graph, stages } = state.workflow;
  const { selection, nodeId, attemptId, runId } = state.active;
  switch (selection.kind) {
    case DispatchSelectionKind.Entry: {
      const entry = graph.entries.find(({ id }) => id === selection.entryId);
      if (entry?.to !== nodeId) {
        throw new Error(`Active workflow entry "${selection.entryId}" does not reach "${nodeId}"`);
      }
      return { kind: selection.kind, entryId: entry.id, bindings: entry.bindings };
    }
    case DispatchSelectionKind.Transition: {
      if (selection.predecessorId === attemptId) {
        throw new Error("Active workflow attempt cannot be its own predecessor");
      }
      const accepted = await readAccepted(
        reader,
        stages,
        state.scope,
        runId,
        selection.predecessorId,
      );
      const origin = graph.nodes.find(({ id }) => id === accepted.result.nodeId);
      if (
        origin?.stage.id !== accepted.stage.id ||
        origin.stage.version !== accepted.stage.version
      ) {
        throw new Error("Accepted predecessor does not use its registered workflow node stage");
      }
      const transition = graph.transitions.find(
        ({ from, outcome }) => from === origin.id && outcome === accepted.result.outcome,
      );
      const route = transition?.route;
      if (route?.kind !== WorkflowRouteKind.Stage || route.to !== nodeId) {
        throw new Error(
          `Accepted result "${origin.id}.${accepted.result.outcome}" does not reach "${nodeId}"`,
        );
      }
      return { kind: selection.kind, accepted, bindings: route.bindings };
    }
  }
}

async function resolveImport(
  state: DispatchRunState,
  reader: DispatchReader,
  entryId: string,
  sourcePort: string,
  expectedType: string,
  label: string,
): Promise<SealedDispatchArtifact | undefined> {
  const source = await reader.readImport(state.active.runId, entryId, sourcePort);
  if (source === undefined) {
    return undefined;
  }
  if (source.runId === state.active.runId && source.attemptId === state.active.attemptId) {
    throw new Error(`${label} cannot import its own output`);
  }
  const { invocation, result } = await readAccepted(
    reader,
    state.workflow.stages,
    state.scope,
    source.runId,
    source.attemptId,
  );
  const ref = result.outputs[source.port];
  if (ref === undefined) {
    throw new Error(`${label} has no selected accepted import output "${source.port}"`);
  }
  return readSealedArtifact(
    reader,
    state.scope,
    {
      kind: BindingSourceKind.ResultOutput,
      runId: invocation.runId,
      attemptId: invocation.attemptId,
      port: source.port,
    },
    label,
    expectedType,
    ref,
  );
}

export async function resolveDispatchBinding(
  state: DispatchRunState,
  reader: DispatchReader,
  path: DispatchPath,
  { port, source }: PortBinding,
  expectedType: string,
): Promise<SealedDispatchArtifact | undefined> {
  const label = `Dispatch "${state.active.nodeId}" port "${port}"`;
  const { runId } = state.active;
  switch (source.kind) {
    case BindingSourceKind.RunInput:
      return readSealedArtifact(
        reader,
        state.scope,
        { kind: source.kind, runId, port: source.port },
        label,
        expectedType,
      );
    case BindingSourceKind.EntryInput:
      if (path.kind !== DispatchSelectionKind.Entry) {
        throw new Error(`${label} cannot use an entry import on a transition`);
      }
      return resolveImport(state, reader, path.entryId, source.port, expectedType, label);
    case BindingSourceKind.InvocationInput:
    case BindingSourceKind.ResultOutput: {
      if (path.kind !== DispatchSelectionKind.Transition) {
        throw new Error(`${label} needs an accepted predecessor`);
      }
      const { invocation, result } = path.accepted;
      const refs =
        source.kind === BindingSourceKind.InvocationInput ? invocation.inputs : result.outputs;
      const ref = refs[source.port];
      if (ref === undefined) {
        return undefined;
      }
      return readSealedArtifact(
        reader,
        state.scope,
        { kind: source.kind, runId, attemptId: invocation.attemptId, port: source.port },
        label,
        expectedType,
        ref,
      );
    }
  }
}
