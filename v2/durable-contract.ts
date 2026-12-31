/** Pi Durable's native task protocol values used by our delivery definitions. */
export const TaskStatus = {
  Running: "running",
  Waiting: "waiting",
  Sleeping: "sleeping",
  Terminal: "terminal",
} as const;

export const TaskOutcomeStatus = {
  Completed: "completed",
  Failed: "failed",
  Aborted: "aborted",
} as const;

export const TaskOwner = {
  Conversation: "conversation",
  Task: "task",
} as const;

export const SignalKind = { Value: "value" } as const;

/** The writer has already committed an unverified handoff. Only the task outcome remains. */
export const stoppedOutcome = {
  status: TaskStatus.Terminal,
  outcome: { status: TaskOutcomeStatus.Completed, result: null },
} as const;

export const DeliveryDocumentKind = "sdlc.delivery";
export const DeliveryTaskKind = "sdlc.delivery";
export const deliveryTaskVersion = 1;
export const Workflow = { Plan: "plan", Delivery: "delivery" } as const;
/** Selects whether the native run ends at Plan or continues to delivery. */
export type Workflow = (typeof Workflow)[keyof typeof Workflow];
export const RepairTaskKind = "sdlc.repair";

export const DecisionKind = {
  Plan: "approve-plan",
  Critical: "critical-edit",
  ApproveRepair: "approve-repair",
  RetryRepair: "retry-repair",
  Exhaustion: "review-exhausted",
} as const;

export const ExhaustionAction = { Stop: "stop", Replan: "replan" } as const;
export const decisionVersion = 1;
