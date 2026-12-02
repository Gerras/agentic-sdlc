import { freezeWorkflowData } from "./definition.js";
import type { StageContract } from "./registry.js";

export const deliveryStageVersion = 1;

export const DeliveryNode = {
  Plan: "plan",
  Implement: "implement",
  Verify: "verify",
  Review: "review",
  Accept: "accept",
} as const;

export const DeliveryPort = {
  Requirements: "requirements",
  Plan: "plan",
  Candidate: "candidate",
  Evidence: "evidence",
  Findings: "findings",
  Feedback: "feedback",
  Approval: "approval",
  Acceptance: "acceptance",
  ImportedPlan: "importedPlan",
} as const;

export const DeliveryArtifactType = {
  Requirements: "requirements@1",
  Plan: "plan@1",
  Candidate: "candidate@1",
  CheckEvidence: "check-evidence@1",
  Findings: "review-findings@1",
  ReviewEvidence: "review-evidence@1",
  Approval: "review-approval@1",
  Acceptance: "acceptance@1",
} as const;

export const DeliveryOutcome = {
  Planned: "planned",
  Implemented: "implemented",
  Passed: "passed",
  Failed: "failed",
  Inconclusive: "inconclusive",
  Approved: "approved",
  ChangesRequested: "changes_requested",
  Accepted: "accepted",
  Blocked: "blocked",
} as const;

const capability = {
  ProposePlan: "propose_plan",
  EditCandidate: "edit_candidate",
  ReadCandidate: "read_candidate",
  RunChecks: "run_checks",
  AssessAcceptance: "assess_acceptance",
} as const;

const requirements = { type: DeliveryArtifactType.Requirements };
const plan = { type: DeliveryArtifactType.Plan };
const candidate = { type: DeliveryArtifactType.Candidate };
const evidence = { type: DeliveryArtifactType.CheckEvidence };
const findings = { type: DeliveryArtifactType.Findings };
const approval = { type: DeliveryArtifactType.Approval };
const acceptance = { type: DeliveryArtifactType.Acceptance };
const blocked = { outputs: {} };

export const deliveryStages: readonly StageContract[] = freezeWorkflowData([
  {
    id: DeliveryNode.Plan,
    version: deliveryStageVersion,
    inputs: { [DeliveryPort.Requirements]: requirements },
    outcomes: {
      [DeliveryOutcome.Planned]: { outputs: { [DeliveryPort.Plan]: plan } },
      [DeliveryOutcome.Blocked]: blocked,
    },
    capabilities: [capability.ProposePlan],
  },
  {
    id: DeliveryNode.Implement,
    version: deliveryStageVersion,
    inputs: {
      [DeliveryPort.Requirements]: requirements,
      [DeliveryPort.Plan]: plan,
      [DeliveryPort.Candidate]: { ...candidate, required: false },
      [DeliveryPort.Feedback]: { ...findings, required: false },
    },
    outcomes: {
      [DeliveryOutcome.Implemented]: { outputs: { [DeliveryPort.Candidate]: candidate } },
      [DeliveryOutcome.Blocked]: blocked,
    },
    capabilities: [capability.ReadCandidate, capability.EditCandidate],
  },
  {
    id: DeliveryNode.Verify,
    version: deliveryStageVersion,
    inputs: {
      [DeliveryPort.Requirements]: requirements,
      [DeliveryPort.Plan]: plan,
      [DeliveryPort.Candidate]: candidate,
    },
    outcomes: {
      [DeliveryOutcome.Passed]: { outputs: { [DeliveryPort.Evidence]: evidence } },
      [DeliveryOutcome.Failed]: { outputs: { [DeliveryPort.Evidence]: evidence } },
      [DeliveryOutcome.Inconclusive]: blocked,
    },
    capabilities: [capability.ReadCandidate, capability.RunChecks],
  },
  {
    id: DeliveryNode.Review,
    version: deliveryStageVersion,
    inputs: {
      [DeliveryPort.Requirements]: requirements,
      [DeliveryPort.Plan]: plan,
      [DeliveryPort.Candidate]: candidate,
      [DeliveryPort.Evidence]: evidence,
    },
    outcomes: {
      [DeliveryOutcome.Approved]: { outputs: { [DeliveryPort.Approval]: approval } },
      [DeliveryOutcome.ChangesRequested]: { outputs: { [DeliveryPort.Findings]: findings } },
      [DeliveryOutcome.Blocked]: blocked,
    },
    capabilities: [capability.ReadCandidate],
  },
  {
    id: DeliveryNode.Accept,
    version: deliveryStageVersion,
    inputs: {
      [DeliveryPort.Requirements]: requirements,
      [DeliveryPort.Plan]: plan,
      [DeliveryPort.Candidate]: candidate,
      [DeliveryPort.Evidence]: evidence,
      [DeliveryPort.Approval]: approval,
    },
    outcomes: {
      [DeliveryOutcome.Accepted]: { outputs: { [DeliveryPort.Acceptance]: acceptance } },
      [DeliveryOutcome.Blocked]: blocked,
    },
    capabilities: [capability.ReadCandidate, capability.AssessAcceptance],
  },
]);
