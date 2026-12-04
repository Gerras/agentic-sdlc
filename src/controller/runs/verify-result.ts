import { isDeepStrictEqual } from "node:util";
import {
  fixtureCheckEngine,
  fixtureCheckFile,
  fixtureCheckId,
  fixtureCheckImage,
  fixtureCheckPass,
  fixtureCheckSource,
} from "../../runner/fixture-check.js";
import type { RunRecord, StageCompletion } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import {
  DeliveryArtifactType,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
} from "../workflow/delivery-contracts.js";
import {
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
  type StageResult,
} from "../workflow/messages.js";
import { digestBytes } from "./manifest-digest.js";
import { prepareResultSuccessor } from "./result-successor.js";

const digestPattern = /^sha256:[a-f0-9]{64}$/u;

/** Captures the successful check's policy snapshot and observed execution interval. */
export type CheckObservation = {
  readonly policyDigest: string;
  readonly startedAt: string;
  readonly finishedAt: string;
};

/** Binds the passing check to its exact candidate, requirements, plan, policy and test definition. */
export async function prepareVerifyCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  planBytes: Uint8Array,
  candidateBytes: Uint8Array,
  observation: CheckObservation,
): Promise<StageCompletion> {
  const candidate = invocation.inputs[DeliveryPort.Candidate];
  const plan = invocation.inputs[DeliveryPort.Plan];
  const requirements = invocation.inputs[DeliveryPort.Requirements];
  if (
    invocation.nodeId !== DeliveryNode.Verify ||
    candidate?.type !== DeliveryArtifactType.Candidate ||
    plan?.type !== DeliveryArtifactType.Plan ||
    requirements?.type !== DeliveryArtifactType.Requirements
  ) {
    throw new Error("Cannot accept Verify without its sealed inputs");
  }
  const artifactBytes = Buffer.from(
    JSON.stringify({
      check: fixtureCheckId,
      definition: { file: fixtureCheckFile, digest: digestBytes(fixtureCheckSource) },
      runner: { engine: fixtureCheckEngine, image: fixtureCheckImage },
      candidateDigest: candidate.digest,
      planDigest: plan.digest,
      requirementsDigest: requirements.digest,
      ...observation,
      ...fixtureCheckPass,
    }),
  );
  const evidence = { type: DeliveryArtifactType.CheckEvidence, digest: digestBytes(artifactBytes) };
  const { version, runId, nodeId, attemptId } = invocation;
  const result: StageResult = {
    version,
    runId,
    nodeId,
    attemptId,
    message: StageMessageKind.Result,
    outcome: DeliveryOutcome.Passed,
    outputs: { [DeliveryPort.Evidence]: evidence },
  };
  const successor = await prepareResultSuccessor(run, invocation, {
    result,
    port: DeliveryPort.Evidence,
    bytes: artifactBytes,
    destination: DeliveryNode.Review,
    carriedInputs: { [DeliveryPort.Plan]: planBytes, [DeliveryPort.Candidate]: candidateBytes },
  });
  return { result, artifactBytes, successor };
}

/** Recognizes the canonical UTC timestamp written by the check controller. */
function recordedTimestamp(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value;
}

/** Verifies a saved check and Review handoff without rerunning Docker or rebinding policy history. */
export async function verifyCheckCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  saved: StageCompletion,
  planBytes: Uint8Array,
  candidateBytes: Uint8Array,
): Promise<void> {
  const value: unknown = JSON.parse(Buffer.from(saved.artifactBytes).toString("utf8"));
  if (
    !isRecord(value) ||
    typeof value.policyDigest !== "string" ||
    !digestPattern.test(value.policyDigest) ||
    !recordedTimestamp(value.startedAt) ||
    !recordedTimestamp(value.finishedAt)
  ) {
    throw new Error("Stored Verify evidence has invalid observation fields");
  }
  const expected = await prepareVerifyCompletion(run, invocation, planBytes, candidateBytes, {
    policyDigest: value.policyDigest,
    startedAt: value.startedAt,
    finishedAt: value.finishedAt,
  });
  if (
    !Buffer.from(expected.artifactBytes).equals(saved.artifactBytes) ||
    !isDeepStrictEqual(saved.result, readStageMessage(expected.result)) ||
    !isDeepStrictEqual(saved.successor, expected.successor)
  ) {
    throw new Error("Stored Verify completion does not match its sealed delivery handoff");
  }
}
