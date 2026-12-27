import type { Admission, RunState } from "./workflow-state.js";

export const traversalLimits = { repair: 1, run: 1 } as const;

/** Refuses an unsupported or missing policy before the owner dispatches any work. */
export function requireTraversalLimits(admission: Admission) {
  const limits = admission.traversalLimits;
  if (limits?.repair !== traversalLimits.repair || limits.run !== traversalLimits.run) {
    throw new Error("Invalid admitted traversal limits");
  }
}

/** Projects both allowances from the original admission, even on terminal replay after a policy change. */
export function traversalBudget(state: RunState) {
  const { repair, run } = state.admission.traversalLimits ?? {};
  if (!Number.isSafeInteger(repair) || !Number.isSafeInteger(run) || repair < 1 || run < 1) {
    throw new Error("Invalid admitted traversal limits");
  }
  const used = state.repairs;
  if (!Number.isSafeInteger(used) || used < 0 || used > repair || used > run) {
    throw new Error("Invalid committed Repair charge");
  }
  return {
    repair: { limit: repair, used, remaining: repair - used },
    run: { limit: run, used, remaining: run - used },
  };
}

/** Authorizes a new traversal only in the transaction that will also schedule its native child. */
export function chargeRepair(current: RunState) {
  requireTraversalLimits(current.admission);
  const { repair, run } = traversalBudget(current);
  if (!repair.remaining || !run.remaining || current.repairTask || current.repairCause) {
    throw new Error("Repair allowance already charged");
  }
  return current.repairs + 1;
}
