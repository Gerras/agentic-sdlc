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

export const DeliveryDocumentKind = "sdlc.delivery";
export const DeliveryTaskKind = "sdlc.delivery";
export const RepairTaskKind = "sdlc.repair";
