import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import type { AcceptedPlan } from "./bindings.js";
import { CheckPhase } from "./check.js";
import { requiresArchitecture } from "./risk.js";
import type { RunState } from "./workflow-state.js";

/** Projects only the mapped evidence for a single stage from the immutable admission. */
function scopedTask(state: RunState, task: ReadyIntakeTask, steps: readonly string[]) {
  const { admission } = state;
  const checks = admission.checks.filter(({ name }) => task.checks.includes(name));
  const requirements = admission.requirements.filter(({ id }) => task.scenarios.includes(id));
  if (
    checks.length !== task.checks.length ||
    requirements.length !== task.scenarios.length ||
    task.writeScope.some((path, index) => path !== admission.task.writeScope[index]) ||
    task.writeScope.length !== admission.task.writeScope.length
  ) {
    throw new Error("Split task differs from the admitted mapping");
  }
  return { task, steps, checks, requirements };
}

/** Binds the two scoped tasks to the revalidated Plan without replacing the original admission. */
export function splitScopes(state: RunState, plan: AcceptedPlan) {
  const { revision } = plan;
  const { admission, replan } = state;
  if (
    !revision ||
    !replan?.previousPlan ||
    replan.invocationId !== plan.binding.invocationId ||
    revision.prerequisite.id !== admission.task.id ||
    revision.child.sourceTaskId !== admission.task.id ||
    revision.child.dependsOn.length !== 1 ||
    revision.child.dependsOn[0] !== admission.task.id ||
    admission.occupiedTaskIds?.includes(revision.child.id) !== false
  ) {
    throw new Error("Missing or stale split source");
  }
  const prerequisite = scopedTask(state, revision.prerequisite, plan.steps);
  const child = scopedTask(state, revision.child, revision.child.steps);
  const supported =
    admission.awaitPlanApproval === true &&
    !admission.pilot &&
    !requiresArchitecture(admission.risk.level) &&
    !admission.awaitRepairApproval &&
    !admission.awaitExhaustionDecision &&
    !state.repairs &&
    !state.repairTask &&
    prerequisite.checks.some(({ phase }) => phase === CheckPhase.PreReview);
  return { prerequisite, child, supported };
}
