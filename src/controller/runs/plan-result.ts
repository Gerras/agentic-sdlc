import { isDeepStrictEqual } from "node:util";
import {
  type PlanArtifact,
  type PlanInput,
  readPlanArtifact,
  readPlanTasks,
} from "../../adapters/plan-role.js";
import type { RunRecord, StageCompletion } from "../../store/run-store.js";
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
import { storedIntake } from "./sealed-inputs.js";
import { readRunStageInputs } from "./stage-dispatch.js";

/** Resolves the pinned requirements and task mappings for a specific Plan invocation. */
export function sealedPlanInput(run: RunRecord, invocation: StageInvocation): PlanInput {
  const { requirements, scenarios } = readRunStageInputs(run);
  const tasks = readPlanTasks(storedIntake(run).tasks);
  if (
    !isDeepStrictEqual(requirements.ref, invocation.inputs[DeliveryPort.Requirements]) ||
    tasks === undefined
  ) {
    throw new Error("Invalid sealed planner inputs");
  }
  return {
    requirementsDigest: requirements.ref.digest,
    tasks,
    scenarios,
  };
}

/** Builds the validated plan artifact and the Implement invocation bound to it. */
export async function preparePlanCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  artifact: PlanArtifact,
): Promise<StageCompletion> {
  if (invocation.nodeId !== DeliveryNode.Plan) {
    throw new Error("Plan result does not belong to the sealed Plan stage");
  }

  const artifactBytes = Buffer.from(JSON.stringify(artifact));
  const ref = { type: DeliveryArtifactType.Plan, digest: digestBytes(artifactBytes) };
  const { version, runId, nodeId, attemptId } = invocation;
  const result: StageResult = {
    version,
    runId,
    nodeId,
    attemptId,
    message: StageMessageKind.Result,
    outcome: DeliveryOutcome.Planned,
    outputs: { [DeliveryPort.Plan]: ref },
  };
  const successor = await prepareResultSuccessor(run, invocation, {
    result,
    port: DeliveryPort.Plan,
    bytes: artifactBytes,
    destination: DeliveryNode.Implement,
  });
  return { result, artifactBytes, successor };
}

/** Revalidates a committed Plan handoff and returns its sealed planning context for dispatch. */
export async function verifyPlanCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  completion: StageCompletion,
): Promise<{ artifact: PlanArtifact; scenarios: PlanInput["scenarios"] }> {
  const value: unknown = JSON.parse(Buffer.from(completion.artifactBytes).toString("utf8"));
  const input = sealedPlanInput(run, invocation);
  const artifact = readPlanArtifact(value, input);
  if (artifact === undefined) {
    throw new Error("Stored plan artifact does not match the sealed plan inputs");
  }
  const expected = await preparePlanCompletion(run, invocation, artifact);
  if (
    !isDeepStrictEqual(completion.result, readStageMessage(expected.result)) ||
    !isDeepStrictEqual(completion.successor, expected.successor) ||
    !Buffer.from(expected.artifactBytes).equals(completion.artifactBytes)
  ) {
    throw new Error("Stored Plan completion does not match the sealed workflow");
  }
  return { artifact, scenarios: input.scenarios };
}
