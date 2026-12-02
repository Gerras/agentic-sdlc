import { digestBytes } from "../../src/controller/runs/manifest-digest.js";
import { BindingSourceKind } from "../../src/controller/workflow/definition.js";
import {
  DeliveryArtifactType,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
} from "../../src/controller/workflow/delivery.js";
import {
  DispatchEvidenceKind,
  DispatchSelectionKind,
} from "../../src/controller/workflow/dispatch-state.js";
import type { ArtifactRef } from "../../src/controller/workflow/messages.js";
import { dispatchFixture, dispatchRunId, missingValue } from "./workflow-dispatch.js";

export function repairFixture() {
  const fixture = dispatchFixture();
  const sealedCandidate = { tree: "A" };
  const evidenceId = "missing-value-diff";
  const candidateDigest = digestBytes(JSON.stringify(sealedCandidate));
  function review(
    attemptId: string,
    options: {
      scenarioId?: string;
      findingCandidate?: string;
      evidenceScenario?: string;
      evidenceCandidate?: string;
      requirements?: ArtifactRef;
      observation?: string;
      repeatFinding?: boolean;
    } = {},
  ) {
    const input = (port: string) =>
      ({
        kind: BindingSourceKind.InvocationInput,
        runId: dispatchRunId,
        attemptId,
        port,
      }) as const;
    const scenarioId = options.scenarioId ?? missingValue;
    const evidenceAddress = {
      kind: DispatchEvidenceKind.Review,
      runId: dispatchRunId,
      attemptId,
      evidenceId,
    } as const;
    const candidate = fixture.put(
      input(DeliveryPort.Candidate),
      DeliveryArtifactType.Candidate,
      sealedCandidate,
    );
    const plan = fixture.put(input(DeliveryPort.Plan), DeliveryArtifactType.Plan, {
      tasks: ["1.1"],
    });
    const checked = fixture.put(input(DeliveryPort.Evidence), DeliveryArtifactType.CheckEvidence, {
      passingChecks: ["unit"],
    });
    const evidence = fixture.put(evidenceAddress, DeliveryArtifactType.ReviewEvidence, {
      scenarioId: options.evidenceScenario ?? scenarioId,
      candidateDigest: options.evidenceCandidate ?? candidateDigest,
      observation: options.observation ?? "The missing-value branch emits zero.",
    });
    const finding = {
      id: "F1",
      scenarioId,
      candidateDigest: options.findingCandidate ?? candidateDigest,
      evidence: { id: evidenceId, ref: evidence },
    };
    const findings = fixture.put(
      { ...input(DeliveryPort.Findings), kind: BindingSourceKind.ResultOutput },
      DeliveryArtifactType.Findings,
      { findings: options.repeatFinding ? [finding, finding] : [finding] },
    );
    const record = fixture.commit(
      DeliveryNode.Review,
      attemptId,
      {
        [DeliveryPort.Requirements]: options.requirements ?? fixture.requirements,
        [DeliveryPort.Candidate]: candidate,
        [DeliveryPort.Plan]: plan,
        [DeliveryPort.Evidence]: checked,
      },
      DeliveryOutcome.ChangesRequested,
      { [DeliveryPort.Findings]: findings },
    );
    return { candidate, evidenceAddress, findings, input, plan, record };
  }
  const repair = (predecessorId: string) =>
    fixture.state(DeliveryNode.Implement, "implement-2", {
      kind: DispatchSelectionKind.Transition,
      predecessorId,
    });
  return { ...fixture, candidateDigest, review, repair };
}
