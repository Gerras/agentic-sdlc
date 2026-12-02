import {
  BindingSourceKind,
  type PortBinding,
  type WorkflowEntry,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "./definition.js";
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
      readonly entry: WorkflowEntry;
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
  const { graph } = state.workflow;
  const { selection, nodeId, attemptId, runId } = state.active;
  switch (selection.kind) {
    case DispatchSelectionKind.Entry: {
      const entry = graph.entries.find(({ id }) => id === selection.entryId);
      if (entry?.to !== nodeId) {
        throw new Error(`Active workflow entry "${selection.entryId}" does not reach "${nodeId}"`);
      }
      return { kind: selection.kind, entry, bindings: entry.bindings };
    }
    case DispatchSelectionKind.Transition: {
      if (selection.predecessorId === attemptId) {
        throw new Error("Active workflow attempt cannot be its own predecessor");
      }
      const accepted = await readAccepted(
        reader,
        state.scope,
        runId,
        selection.predecessorId,
        state.workflow,
      );
      const { route } = accepted;
      if (route?.kind !== WorkflowRouteKind.Stage || route.to !== nodeId) {
        throw new Error(
          `Accepted result "${accepted.result.nodeId}.${accepted.result.outcome}" does not reach "${nodeId}"`,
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
  const { invocation, result, route } = await readAccepted(
    reader,
    state.scope,
    source.runId,
    source.attemptId,
  );
  if (
    route?.kind !== WorkflowRouteKind.Terminal ||
    route.status !== WorkflowTerminalStatus.Completed ||
    !route.exports?.includes(source.port)
  ) {
    throw new Error(
      `${label} has no authorized export "${source.port}" on ${result.nodeId}.${result.outcome}`,
    );
  }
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
    case BindingSourceKind.RunInput: {
      const artifact = await readSealedArtifact(
        reader,
        state.scope,
        { kind: source.kind, runId, port: source.port },
        label,
        expectedType,
      );
      if (
        artifact === undefined &&
        state.workflow.graph.runInputs[source.port]?.required !== false
      ) {
        throw new Error(
          `${label} is missing required port "${port}" from run input "${source.port}"`,
        );
      }
      return artifact;
    }
    case BindingSourceKind.EntryInput: {
      if (path.kind !== DispatchSelectionKind.Entry) {
        throw new Error(`${label} cannot use an entry import on a transition`);
      }
      const artifact = await resolveImport(
        state,
        reader,
        path.entry.id,
        source.port,
        expectedType,
        label,
      );
      if (artifact === undefined && path.entry.inputs[source.port]?.required !== false) {
        throw new Error(
          `${label} is missing required port "${port}" from entry input "${source.port}"`,
        );
      }
      return artifact;
    }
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
