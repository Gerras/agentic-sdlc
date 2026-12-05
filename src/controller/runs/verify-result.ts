import { isDeepStrictEqual } from "node:util";
import {
  type FixtureCheck,
  fixtureCheckEngine,
  fixtureCheckId,
  fixtureCheckImage,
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

/** Reads and type-checks the three sealed bindings required by Verify. */
function verifyBindings(invocation: StageInvocation) {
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
  return { candidate, plan, requirements };
}

/** Binds fresh passing evidence to its exact inputs and the runner that observed the check. */
export function prepareVerifyCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  planBytes: Uint8Array,
  candidateBytes: Uint8Array,
  check: FixtureCheck,
  observation: CheckObservation,
): Promise<StageCompletion> {
  const { candidate, plan, requirements } = verifyBindings(invocation);
  const artifactBytes = Buffer.from(
    JSON.stringify({
      check: fixtureCheckId,
      definition: { file: check.file, digest: digestBytes(check.source) },
      runner: { engine: fixtureCheckEngine, image: fixtureCheckImage },
      candidateDigest: candidate.digest,
      planDigest: plan.digest,
      requirementsDigest: requirements.digest,
      ...observation,
      exitCode: 0,
      tests: check.tests,
      passed: check.tests,
      skipped: 0,
    }),
  );
  return evidenceHandoff(run, invocation, planBytes, candidateBytes, artifactBytes);
}

/** Routes the digest of the supplied evidence through the sealed Verify-to-Review edge. */
async function evidenceHandoff(
  run: RunRecord,
  invocation: StageInvocation,
  planBytes: Uint8Array,
  candidateBytes: Uint8Array,
  artifactBytes: Uint8Array,
): Promise<StageCompletion> {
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

/** Recognizes a SHA-256 identity in the versioned check evidence. */
function recordedDigest(value: unknown): value is string {
  return typeof value === "string" && digestPattern.test(value);
}

/** Validates the historical check-evidence@1 format without using today's runner definition. */
function validateRecordedEvidence(
  value: unknown,
  invocation: StageInvocation,
  requiredTests?: number,
) {
  const { candidate, plan, requirements } = verifyBindings(invocation);
  if (
    !isRecord(value) ||
    value.candidateDigest !== candidate.digest ||
    value.planDigest !== plan.digest ||
    value.requirementsDigest !== requirements.digest ||
    !recordedDigest(value.policyDigest) ||
    !recordedTimestamp(value.startedAt) ||
    !recordedTimestamp(value.finishedAt) ||
    typeof value.check !== "string" ||
    value.check.length === 0 ||
    !isRecord(value.definition) ||
    typeof value.definition.file !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(value.definition.file) ||
    !recordedDigest(value.definition.digest) ||
    !isRecord(value.runner) ||
    typeof value.runner.engine !== "string" ||
    !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)? \d+\.\d+\.\d+(?:[-+][\w.-]+)? linux\/[\w-]+$/u.test(
      value.runner.engine,
    ) ||
    !recordedDigest(value.runner.image) ||
    value.exitCode !== 0 ||
    typeof value.tests !== "number" ||
    !Number.isSafeInteger(value.tests) ||
    value.tests <= 0 ||
    (requiredTests !== undefined && value.tests !== requiredTests) ||
    value.passed !== value.tests ||
    value.skipped !== 0
  ) {
    throw new Error("Stored Verify evidence has invalid check metadata or input bindings");
  }
}

/** Verifies a saved check and Review handoff, requiring both passing tests for a repaired candidate. */
export async function verifyCheckCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  saved: StageCompletion,
  planBytes: Uint8Array,
  candidateBytes: Uint8Array,
  requiredTests?: number,
): Promise<void> {
  const value: unknown = JSON.parse(Buffer.from(saved.artifactBytes).toString("utf8"));
  validateRecordedEvidence(value, invocation, requiredTests);
  const expected = await evidenceHandoff(
    run,
    invocation,
    planBytes,
    candidateBytes,
    saved.artifactBytes,
  );
  if (
    !isDeepStrictEqual(saved.result, readStageMessage(expected.result)) ||
    !isDeepStrictEqual(saved.successor, expected.successor)
  ) {
    throw new Error("Stored Verify completion does not match its sealed delivery handoff");
  }
}
