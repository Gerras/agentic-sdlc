import { isDeepStrictEqual } from "node:util";
import { type PlanArtifact, readPlanArtifact, readPlanTasks } from "../../adapters/plan-role.js";
import type { PlanCompletion, RunRecord } from "../../store/run-store.js";
import { BindingSourceKind } from "../workflow/definition.js";
import {
  DeliveryArtifactType,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
} from "../workflow/delivery-contracts.js";
import { DispatchSelectionKind } from "../workflow/dispatch-state.js";
import {
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
  type StageResult,
} from "../workflow/messages.js";
import { digestBytes } from "./manifest-digest.js";
import { emptyDispatchHistory } from "./plan-entry.js";
import { storedIntake } from "./sealed-inputs.js";
import { prepareRunStage, readRunStageInputs } from "./stage-dispatch.js";

export function sealedPlanInput(run: RunRecord, invocation: StageInvocation) {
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

export async function preparePlanCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  artifact: PlanArtifact,
): Promise<PlanCompletion> {
  const { workflow, scope } = readRunStageInputs(run);
  const node = workflow.graph.nodes.find(({ id }) => id === invocation.nodeId);
  if (node?.stage.id !== DeliveryNode.Plan) {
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
  const requested = {
    runId,
    nodeId: DeliveryNode.Implement,
    attemptId: `${attemptId}:next:${DeliveryNode.Implement}`,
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
      async readAcceptedAttempt(selectedRun, selectedAttempt) {
        if (selectedRun === runId && selectedAttempt === attemptId) {
          return { workflow, scope, stage: node.stage, invocation, result };
        }
        return undefined;
      },
      async readArtifact(address) {
        if (
          address.kind === BindingSourceKind.ResultOutput &&
          address.runId === runId &&
          address.attemptId === attemptId &&
          address.port === DeliveryPort.Plan
        ) {
          return { ref, bytes: artifactBytes, scope };
        }
        return undefined;
      },
    },
  );
  return { result, artifactBytes, successor };
}

export async function verifyPlanCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  completion: PlanCompletion,
): Promise<void> {
  const value: unknown = JSON.parse(Buffer.from(completion.artifactBytes).toString("utf8"));
  const artifact = readPlanArtifact(value, sealedPlanInput(run, invocation));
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
}
