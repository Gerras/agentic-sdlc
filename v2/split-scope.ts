import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import type { AcceptedPlan } from "./bindings.js";
import { CheckPhase } from "./check.js";
import { requiresArchitecture } from "./risk.js";
import type { Admission, RunState } from "./workflow-state.js";

/** Projects only the mapped evidence for a single stage from the immutable admission. */
function scopedTask(
  admission: Pick<Admission, "task" | "checks" | "requirements">,
  task: ReadyIntakeTask,
  steps: readonly string[],
) {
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
  const prerequisite = scopedTask(admission, revision.prerequisite, plan.steps);
  const child = scopedTask(admission, revision.child, revision.child.steps);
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

/** Selects only the step identified by a writer or sealed candidate, never by a model reply. */
export function roleScope(
  admission: Pick<Admission, "task" | "checks" | "requirements">,
  plan: AcceptedPlan,
  taskId?: string,
) {
  const { revision } = plan;
  if (!revision && taskId === undefined) {
    return;
  }
  if (revision && taskId === revision.prerequisite.id) {
    const scope = scopedTask(admission, revision.prerequisite, plan.steps);
    return {
      ...scope,
      cumulative: false,
      reviewRequirements: scope.requirements,
      reviewScenarios: scope.task.scenarios,
    };
  }
  if (revision && taskId === revision.child.id) {
    const scope = scopedTask(admission, revision.child, revision.child.steps);
    return {
      ...scope,
      cumulative: true,
      reviewRequirements: admission.requirements,
      reviewScenarios: plan.scenarios,
    };
  }
  throw new Error("Unexpected split task identity");
}

/** The prerequisite has its own checks. Cumulative review needs every original check. */
export function reviewChecks(state: RunState) {
  const plan = state.plan?.accepted;
  const { checks } = state.admission;
  if (!plan?.revision) {
    return checks.filter(({ phase }) => phase === CheckPhase.PreReview);
  }
  const split = splitScopes(state, plan);
  if (!split.supported) {
    throw new Error("Split delivery is outside the approved policy");
  }
  return state.prerequisite ? checks : split.prerequisite.checks;
}
