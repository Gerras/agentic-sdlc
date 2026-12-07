import { isDeepStrictEqual } from "node:util";
import {
  fixtureExportBase,
  fixtureExportPath,
  fixtureExportRepair,
} from "../../adapters/fixture-implementer.js";
import { reviewedExportScenarios } from "../../adapters/review-role.js";
import type { RunAcceptance, RunRecord, TerminalStageCompletion } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import { DeliveryArtifactType, DeliveryOutcome, DeliveryPort } from "../workflow/delivery.js";
import { type StageInvocation, StageMessageKind } from "../workflow/messages.js";
import { digestBytes } from "./manifest-digest.js";
import { acceptancePatchFilename } from "./report-files.js";
import { readRunStageInputs } from "./stage-dispatch.js";

/** Builds a unified replacement for the fixture's one known LF-terminated file. */
function fixturePatch() {
  const before = fixtureExportBase.trimEnd().split("\n");
  const after = fixtureExportRepair.trimEnd().split("\n");
  return [
    `diff --git a/${fixtureExportPath} b/${fixtureExportPath}`,
    `--- a/${fixtureExportPath}`,
    `+++ b/${fixtureExportPath}`,
    `@@ -1,${before.length} +1,${after.length} @@`,
    ...before.map((line) => `-${line}`),
    ...after.map((line) => `+${line}`),
    "",
  ].join("\n");
}

/** Binds the fixture decision and reproducible patch to the sealed base and gate inputs. */
function fixtureAcceptance(run: RunRecord, invocation: StageInvocation, reviewAttemptId: string) {
  const { scope, scenarios } = readRunStageInputs(run);
  const patch = fixturePatch();
  return {
    baseRevision: scope.baseRevision,
    baseDigest: scope.baseDigest,
    inputs: { ...invocation.inputs },
    reviewAttemptId,
    verifiedScenarioIds: reviewedExportScenarios,
    remainingScenarioIds: scenarios
      .map(({ id }) => id)
      .filter((id) => !reviewedExportScenarios.some((verified) => verified === id)),
    patchDigest: digestBytes(patch),
    patch,
  };
}

/** Prepares the registered terminal result after the controller has validated both gates. */
export function prepareAcceptance(
  run: RunRecord,
  invocation: StageInvocation,
  reviewAttemptId: string,
): TerminalStageCompletion {
  const artifactBytes = Buffer.from(
    JSON.stringify(fixtureAcceptance(run, invocation, reviewAttemptId)),
  );
  const { version, runId, nodeId, attemptId } = invocation;
  return {
    artifactBytes,
    result: {
      version,
      runId,
      nodeId,
      attemptId,
      message: StageMessageKind.Result,
      outcome: DeliveryOutcome.Accepted,
      outputs: {
        [DeliveryPort.Acceptance]: {
          type: DeliveryArtifactType.Acceptance,
          digest: digestBytes(artifactBytes),
        },
      },
    },
  };
}

/** Checks a committed artifact against its invocation and pinned fixture before exposing it. */
export function readAcceptance(
  run: RunRecord,
  { invocation, reviewAttemptId, completion }: RunAcceptance,
) {
  const { patch, ...summary } = fixtureAcceptance(run, invocation, reviewAttemptId);
  const value: unknown = JSON.parse(Buffer.from(completion.artifactBytes).toString("utf8"));
  if (!isRecord(value) || !isDeepStrictEqual(value, { ...summary, patch })) {
    throw new Error("Stored Accept artifact does not match its sealed fixture and inputs");
  }
  return { result: completion.result, summary, patch };
}

/** Formats the report's gate references and scenario dispositions from validated acceptance. */
export function formatAcceptanceReport({ result, summary }: ReturnType<typeof readAcceptance>) {
  const { baseRevision, inputs, patchDigest, verifiedScenarioIds, remainingScenarioIds } = summary;
  return [
    "## Fixture acceptance",
    `Accepted attempt: ${result.attemptId}`,
    `Base revision: ${baseRevision}`,
    `Candidate: ${inputs[DeliveryPort.Candidate]?.digest}`,
    `Verify evidence: ${inputs[DeliveryPort.Evidence]?.digest}`,
    `Independent Review approval: ${inputs[DeliveryPort.Approval]?.digest}`,
    `Verified patch: [${acceptancePatchFilename}](${acceptancePatchFilename}) (${patchDigest})`,
    [
      ...verifiedScenarioIds.map((id) => `- Verified: ${id}`),
      ...remainingScenarioIds.map((id) => `- Unverified: ${id}`),
    ].join("\n"),
  ].join("\n\n");
}
