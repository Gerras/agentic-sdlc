import type { PolicyContext, PolicyEvent, PolicyStatus } from "./contracts.js";
import { applyEvent, initialTask, type TaskState, taskStatus } from "./task-policy.js";

export * from "./contracts.js";
export { readPolicyEvent } from "./events.js";
export { readRiskPolicy, readSealedRiskPolicy } from "./risk.js";

/** Computes eligible tasks from the same policy rules for stored and proposed observations. */
export function projectPolicy(
  context: PolicyContext,
  events: readonly PolicyEvent[],
  proposed?: PolicyEvent,
): PolicyStatus {
  const initiallyEligible = new Set(context.initialTaskIds);
  const tasks = new Map<string, TaskState>();
  for (const task of context.tasks) {
    if (tasks.has(task.id)) {
      throw new Error(`Duplicate policy task ID ${task.id}.`);
    }
    tasks.set(task.id, initialTask(context, task, initiallyEligible.has(task.id)));
  }
  for (const taskId of initiallyEligible) {
    if (!tasks.has(taskId)) {
      throw new Error(`Unknown initially eligible policy task ${taskId}.`);
    }
  }

  /** Rejects events for tasks outside the admitted task set. */
  function apply(event: PolicyEvent) {
    const task = tasks.get(event.taskId);
    if (task === undefined || !task.initiallyEligible) {
      throw new Error(`Policy task ${event.taskId} is not initially eligible for a decision.`);
    }
    applyEvent(context, task, event);
  }
  for (const event of events) {
    apply(event);
  }
  if (proposed !== undefined) {
    apply(proposed);
  }

  const status = [...tasks.values()].map((task) => taskStatus(context, task));
  const byId = new Map(status.map((task) => [task.id, task]));
  return {
    eligibleTaskIds: [...initiallyEligible].filter(
      (taskId) => byId.get(taskId)?.prospectiveGrant !== undefined,
    ),
    tasks: status,
  };
}
