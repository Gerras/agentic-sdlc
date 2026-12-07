import { isDeepStrictEqual } from "node:util";
import { fixtureExportBase } from "../../adapters/fixture-implementer.js";
import { type ImplementEdit, readImplementEdit } from "../../adapters/implement-role.js";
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
import { readRunStageInputs } from "./stage-dispatch.js";

/** Seals the replacement over the original base and binds Verify to the resulting candidate. */
export async function prepareImplementCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  source: string,
  edit: ImplementEdit,
  planBytes: Uint8Array,
): Promise<StageCompletion> {
  const plan = invocation.inputs[DeliveryPort.Plan];
  if (invocation.nodeId !== DeliveryNode.Implement || plan?.type !== DeliveryArtifactType.Plan) {
    throw new Error("Cannot complete Implement without its accepted Plan");
  }
  const { scope } = readRunStageInputs(run);
  const { baseRevision, baseDigest } = scope;
  const { path, contents } = edit;
  const artifact = {
    baseRevision,
    baseDigest,
    planDigest: plan.digest,
    edits: [{ path, beforeDigest: digestBytes(source), contents }],
  };
  const artifactBytes = Buffer.from(JSON.stringify(artifact));
  const candidate = { type: DeliveryArtifactType.Candidate, digest: digestBytes(artifactBytes) };
  const { version, runId, nodeId, attemptId } = invocation;
  const result: StageResult = {
    version,
    runId,
    nodeId,
    attemptId,
    message: StageMessageKind.Result,
    outcome: DeliveryOutcome.Implemented,
    outputs: { [DeliveryPort.Candidate]: candidate },
  };
  const successor = await prepareResultSuccessor(run, invocation, {
    result,
    port: DeliveryPort.Candidate,
    bytes: artifactBytes,
    destination: DeliveryNode.Verify,
    carriedInputs: { [DeliveryPort.Plan]: planBytes },
  });
  return { result, artifactBytes, successor };
}

/** Restores the edit against its worker input, keeping its receipt sealed to the original Git base. */
export async function verifyImplementCompletion(
  run: RunRecord,
  invocation: StageInvocation,
  completion: StageCompletion,
  planBytes: Uint8Array,
  source = fixtureExportBase,
): Promise<ImplementEdit> {
  const data: unknown = JSON.parse(Buffer.from(completion.artifactBytes).toString("utf8"));
  if (!isRecord(data) || !Array.isArray(data.edits) || data.edits.length !== 1) {
    throw new Error("Invalid stored Implement candidate");
  }
  const raw: unknown = data.edits[0];
  const edit = isRecord(raw)
    ? readImplementEdit({ path: raw.path, contents: raw.contents }, { source })
    : undefined;
  if (edit === undefined) {
    throw new Error("Invalid stored Implement edit");
  }
  const expected = await prepareImplementCompletion(
    run,
    invocation,
    fixtureExportBase,
    edit,
    planBytes,
  );
  if (
    !isDeepStrictEqual(completion.result, readStageMessage(expected.result)) ||
    !isDeepStrictEqual(completion.successor, expected.successor) ||
    !Buffer.from(expected.artifactBytes).equals(completion.artifactBytes)
  ) {
    throw new Error("Stored Implement completion does not match the sealed workflow");
  }
  return edit;
}
