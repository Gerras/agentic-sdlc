import { isDeepStrictEqual } from "node:util";
import { digestBytes } from "../controller/runs/manifest-digest.js";
import {
  DeliveryArtifactType,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
} from "../controller/workflow/delivery-contracts.js";
import { sameAttempt } from "../controller/workflow/dispatch-records.js";
import {
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
  type StageResult,
} from "../controller/workflow/messages.js";

/** A successful single-artifact stage result and the invocation it queues. */
export interface StageCompletion {
  readonly result: StageResult;
  readonly artifactBytes: Uint8Array;
  readonly successor: StageInvocation;
}

/** A committed result that ends delivery without creating another invocation. */
export type TerminalStageCompletion = Omit<StageCompletion, "successor"> & {
  readonly successor?: never;
};

/** The ledger receipt for either a stage handoff or a terminal decision. */
export type StageReceipt = StageCompletion | TerminalStageCompletion;

export const stageCheckpoints = {
  [DeliveryNode.Plan]: {
    node: DeliveryNode.Plan,
    label: "Plan",
    outcome: DeliveryOutcome.Planned,
    artifactType: DeliveryArtifactType.Plan,
    port: DeliveryPort.Plan,
    next: DeliveryNode.Implement,
    nextLabel: "Implement",
    carryInputs: [],
  },
  [DeliveryNode.Implement]: {
    node: DeliveryNode.Implement,
    label: "Implement",
    outcome: DeliveryOutcome.Implemented,
    artifactType: DeliveryArtifactType.Candidate,
    port: DeliveryPort.Candidate,
    next: DeliveryNode.Verify,
    nextLabel: "Verify",
    carryInputs: [DeliveryPort.Requirements, DeliveryPort.Plan],
  },
  [DeliveryNode.Verify]: {
    node: DeliveryNode.Verify,
    label: "Verify",
    outcome: DeliveryOutcome.Passed,
    artifactType: DeliveryArtifactType.CheckEvidence,
    port: DeliveryPort.Evidence,
    next: DeliveryNode.Review,
    nextLabel: "Review",
    carryInputs: [DeliveryPort.Requirements, DeliveryPort.Plan, DeliveryPort.Candidate],
  },
  [DeliveryNode.Review]: {
    node: DeliveryNode.Review,
    label: "Review",
    outcome: DeliveryOutcome.ChangesRequested,
    artifactType: DeliveryArtifactType.Findings,
    port: DeliveryPort.Findings,
    successorPort: DeliveryPort.Feedback,
    next: DeliveryNode.Implement,
    nextLabel: "repair Implement",
    carryInputs: [DeliveryPort.Requirements, DeliveryPort.Plan, DeliveryPort.Candidate],
  },
  [DeliveryNode.Accept]: {
    node: DeliveryNode.Accept,
    label: "Accept",
    outcome: DeliveryOutcome.Accepted,
    artifactType: DeliveryArtifactType.Acceptance,
    port: DeliveryPort.Acceptance,
  },
} as const;

const reviewApprovalCheckpoint = {
  node: DeliveryNode.Review,
  label: "Review",
  outcome: DeliveryOutcome.Approved,
  artifactType: DeliveryArtifactType.Approval,
  port: DeliveryPort.Approval,
  successorPort: DeliveryPort.Approval,
  next: DeliveryNode.Accept,
  nextLabel: "Accept",
  carryInputs: [
    DeliveryPort.Requirements,
    DeliveryPort.Plan,
    DeliveryPort.Candidate,
    DeliveryPort.Evidence,
  ],
} as const;

/** Defines a stage outcome's required result and successor bindings. */
export type StageCheckpoint =
  | (typeof stageCheckpoints)[keyof typeof stageCheckpoints]
  | typeof reviewApprovalCheckpoint;

/** Chooses the approved Review checkpoint when the submitted or saved outcome is approval. */
export function resultCheckpoint(checkpoint: StageCheckpoint, outcome: string): StageCheckpoint {
  return checkpoint.node === DeliveryNode.Review && outcome === DeliveryOutcome.Approved
    ? reviewApprovalCheckpoint
    : checkpoint;
}

/** Resolves the checkpoint for a stage reached through an accepted predecessor. */
export function successorCheckpoint(nodeId: string) {
  if (
    nodeId !== DeliveryNode.Implement &&
    nodeId !== DeliveryNode.Verify &&
    nodeId !== DeliveryNode.Review &&
    nodeId !== DeliveryNode.Accept
  ) {
    throw new Error("Unsupported delivery successor checkpoint");
  }
  return stageCheckpoints[nodeId];
}

/** Validates the ledger identities and digest bindings before persisting or reading a result. */
export function checkedCompletion(
  checkpoint: StageCheckpoint,
  invocation: StageInvocation,
  completion: StageReceipt,
): StageReceipt & { readonly digest: string; readonly artifactBytes: Uint8Array<ArrayBuffer> } {
  const result = readStageMessage(completion.result);
  const artifactBytes = Uint8Array.from(completion.artifactBytes);
  const digest = digestBytes(artifactBytes);
  const artifactRef = { type: checkpoint.artifactType, digest };
  if (
    invocation.nodeId !== checkpoint.node ||
    result.message !== StageMessageKind.Result ||
    !sameAttempt(result, invocation) ||
    result.outcome !== checkpoint.outcome ||
    Object.keys(result.outputs).length !== 1 ||
    !isDeepStrictEqual(result.outputs[checkpoint.port], artifactRef)
  ) {
    throw new Error(
      `Invalid ${checkpoint.label} result or artifact for attempt "${invocation.attemptId}"`,
    );
  }
  if (checkpoint.node === DeliveryNode.Accept) {
    if (completion.successor !== undefined) {
      throw new Error(`Terminal Accept has a successor for attempt "${result.attemptId}"`);
    }
    return { result, digest, artifactBytes };
  }
  const successor = readStageMessage(completion.successor);
  const successorPort =
    checkpoint.node === DeliveryNode.Review ? checkpoint.successorPort : checkpoint.port;
  if (
    successor.message !== StageMessageKind.Invoke ||
    successor.runId !== result.runId ||
    successor.nodeId !== checkpoint.next ||
    successor.attemptId === result.attemptId ||
    !isDeepStrictEqual(successor.inputs[successorPort], artifactRef) ||
    checkpoint.carryInputs.some(
      (port) =>
        invocation.inputs[port] === undefined ||
        !isDeepStrictEqual(successor.inputs[port], invocation.inputs[port]),
    )
  ) {
    throw new Error(
      `Invalid ${checkpoint.nextLabel} successor for ${checkpoint.label} attempt "${result.attemptId}"`,
    );
  }
  return { result, successor, digest, artifactBytes };
}
