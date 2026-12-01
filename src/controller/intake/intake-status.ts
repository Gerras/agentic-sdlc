export const IntakeStatus = {
  Ready: "ready",
  PlanningRequired: "planning_required",
} as const;

export type IntakeStatus = (typeof IntakeStatus)[keyof typeof IntakeStatus];
