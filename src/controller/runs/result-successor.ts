import type { RunRecord } from "../../store/run-store.js";
import { BindingSourceKind } from "../workflow/definition.js";
import { DispatchEvidenceKind, DispatchSelectionKind } from "../workflow/dispatch-state.js";
import type { ArtifactRef, StageInvocation, StageResult } from "../workflow/messages.js";
import { emptyDispatchHistory } from "./plan-entry.js";
import { prepareRunStage, readRunStageInputs } from "./stage-dispatch.js";

/** Supplies one validated stage output to the graph binding that consumes it. */
type OutputTransition = {
  readonly result: StageResult;
  readonly port: string;
  readonly bytes: Uint8Array;
  readonly destination: string;
  readonly carriedInputs?: Readonly<Record<string, Uint8Array>>;
  readonly reviewEvidence?: {
    readonly id: string;
    readonly ref: ArtifactRef;
    readonly bytes: Uint8Array;
  };
};

/** Resolves the next invocation from the sealed graph and the proposed result's exact lineage. */
export async function prepareResultSuccessor(
  run: RunRecord,
  invocation: StageInvocation,
  { result, port, bytes, destination, carriedInputs, reviewEvidence }: OutputTransition,
): Promise<StageInvocation> {
  const { workflow, scope } = readRunStageInputs(run);
  const { runId, nodeId, attemptId } = invocation;
  const node = workflow.graph.nodes.find(({ id }) => id === nodeId);
  const ref = result.outputs[port];
  if (node === undefined || ref === undefined) {
    throw new Error("Cannot bind the successor without its sealed producer and output");
  }

  const requested = {
    runId,
    nodeId: destination,
    attemptId: `${attemptId}:next:${destination}`,
  };
  const { invocation: successor } = await prepareRunStage(
    run,
    {
      ...requested,
      selection: { kind: DispatchSelectionKind.Transition, predecessorId: attemptId },
    },
    requested,
    {
      ...emptyDispatchHistory,
      /** Exposes the validated predecessor for resolution of this one transition. */
      async readAcceptedAttempt(selectedRun, selectedAttempt) {
        if (selectedRun === runId && selectedAttempt === attemptId) {
          return { workflow, scope, stage: node.stage, invocation, result };
        }
        return undefined;
      },
      /** Resolves only the producer's port bindings and its own review attachment. */
      async readArtifact(address) {
        if (
          address.kind === DispatchEvidenceKind.Review &&
          address.runId === runId &&
          address.attemptId === attemptId &&
          reviewEvidence?.id === address.evidenceId
        ) {
          return { ref: reviewEvidence.ref, bytes: reviewEvidence.bytes, scope };
        }
        if (
          address.runId !== runId ||
          (address.kind !== BindingSourceKind.ResultOutput &&
            address.kind !== BindingSourceKind.InvocationInput) ||
          address.attemptId !== attemptId
        ) {
          return undefined;
        }
        if (address.kind === BindingSourceKind.ResultOutput) {
          return address.port === port ? { ref, bytes, scope } : undefined;
        }
        const inputRef = invocation.inputs[address.port];
        const inputBytes = carriedInputs?.[address.port];
        if (inputRef !== undefined && inputBytes !== undefined) {
          return { ref: inputRef, bytes: inputBytes, scope };
        }
        return undefined;
      },
    },
  );
  return successor;
}
