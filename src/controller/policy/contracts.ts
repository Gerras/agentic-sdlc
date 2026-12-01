export const RiskLevel = {
  Low: "low",
  Medium: "medium",
  High: "high",
  Critical: "critical",
} as const;

export type RiskLevel = (typeof RiskLevel)[keyof typeof RiskLevel];

export const PolicyStage = {
  Architecture: "architecture",
  Plan: "plan",
  Implement: "implement",
  Verify: "verify",
  Review: "review",
  Accept: "accept",
} as const;

export type PolicyStage = (typeof PolicyStage)[keyof typeof PolicyStage];

export const PolicyAction = {
  Edit: "edit",
  ContractChange: "contract_change",
  PrivilegedCommand: "privileged_command",
  ExternalEffect: "external_effect",
} as const;

export type PolicyAction = (typeof PolicyAction)[keyof typeof PolicyAction];

export function requiresOperationDetails(action: PolicyAction): boolean {
  return action === PolicyAction.PrivilegedCommand || action === PolicyAction.ExternalEffect;
}

export type PolicyOperationDetails = {
  readonly operation: string;
  readonly destination: string;
};

export const PolicyEventKind = {
  Observe: "observe",
  Informational: "informational",
  Approve: "approve",
  Escalate: "escalate",
} as const;

type PolicyTaskEvent = { readonly taskId: string };

export type PolicyObservation = PolicyTaskEvent & {
  readonly kind: typeof PolicyEventKind.Observe;
  readonly scope: readonly string[];
  readonly action: PolicyAction;
  readonly revision: string;
  readonly details?: PolicyOperationDetails;
};

export type PolicyEvent =
  | PolicyObservation
  | (PolicyTaskEvent & {
      readonly kind: typeof PolicyEventKind.Informational;
      readonly reason: string;
    })
  | (PolicyTaskEvent & {
      readonly kind: typeof PolicyEventKind.Approve;
      readonly requestKey: string;
    })
  | (PolicyTaskEvent & { readonly kind: typeof PolicyEventKind.Escalate; readonly reason: string });

export type PolicyDecision = {
  readonly key: string;
  readonly action: PolicyAction;
  readonly scope: readonly string[];
  readonly revision: string;
  readonly details?: PolicyOperationDetails;
};

export type PolicyTaskStatus = Omit<PolicyDecision, "key"> & {
  readonly id: string;
  readonly risk: RiskLevel;
  readonly stages: readonly PolicyStage[];
  readonly pendingChecks: readonly string[];
  readonly informational: readonly string[];
  readonly escalation?: string;
  readonly awaitingOperation?: true;
  readonly approvalRequest?: PolicyDecision;
  readonly approval?: PolicyDecision;
  readonly prospectiveGrant?: PolicyDecision;
};

export type PolicyStatus = {
  readonly eligibleTaskIds: readonly string[];
  readonly tasks: readonly PolicyTaskStatus[];
};

type Privilege = Exclude<PolicyAction, typeof PolicyAction.Edit>;

export type RiskPolicy = {
  readonly defaultRisk: RiskLevel;
  readonly paths: Readonly<Partial<Record<string, RiskLevel>>>;
  readonly tasks: Readonly<Partial<Record<string, RiskLevel>>>;
  readonly privileges: Readonly<Record<Privilege, RiskLevel>>;
};

export type PolicyTask = {
  readonly id: string;
  readonly writeScope?: readonly string[];
  readonly checks?: readonly string[];
};

export type PolicyContext = {
  readonly runId: string;
  readonly manifestDigest: string;
  readonly policy: RiskPolicy;
  readonly tasks: readonly PolicyTask[];
  readonly initialTaskIds: readonly string[];
};
