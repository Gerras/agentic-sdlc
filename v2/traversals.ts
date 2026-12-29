import type { Admission, RunState } from "./workflow-state.js";

const defaultLimits = { repair: 1, run: 1 } as const;
const exhaustionLimits = { ...defaultLimits, replan: 1 } as const;
const replanRunLimit = defaultLimits.run + exhaustionLimits.replan;

/** Pins the local run-wide choice and the finite Repair and replan loop allowances. */
export function resolveTraversalLimits(
  allowReplan: boolean,
  maximumTraversals: number = defaultLimits.run,
): Admission["traversalLimits"] {
  if (maximumTraversals === defaultLimits.run) {
    return allowReplan ? exhaustionLimits : defaultLimits;
  }
  if (allowReplan && maximumTraversals === replanRunLimit) {
    return { ...exhaustionLimits, run: replanRunLimit };
  }
  throw new Error("Invalid admitted traversal limits");
}

/** Refuses an unsupported or missing policy before the owner dispatches any work. */
export function requireTraversalLimits(admission: Admission) {
  const limits = admission.traversalLimits;
  const expected = resolveTraversalLimits(
    Boolean(admission.awaitExhaustionDecision || admission.awaitPlanApproval),
    limits?.run,
  );
  if (
    limits?.repair !== expected.repair ||
    limits.run !== expected.run ||
    limits.replan !== expected.replan ||
    (admission.pilot && (admission.awaitExhaustionDecision || admission.awaitPlanApproval))
  ) {
    throw new Error("Invalid admitted traversal limits");
  }
}

/** Projects the admitted loop and run allowances, including on historical terminal replay. */
export function traversalBudget(state: RunState) {
  const { repair, run, replan } = state.admission.traversalLimits ?? {};
  if (!Number.isSafeInteger(repair) || !Number.isSafeInteger(run) || repair < 1 || run < 1) {
    throw new Error("Invalid admitted traversal limits");
  }
  const used = state.repairs;
  const replans = state.replan ? 1 : 0;
  const spent = used + replans;
  if (replan !== undefined && (!Number.isSafeInteger(replan) || replan < 1)) {
    throw new Error("Invalid admitted traversal limits");
  }
  if (
    !Number.isSafeInteger(used) ||
    used < 0 ||
    used > repair ||
    spent > run ||
    replans > (replan ?? 0)
  ) {
    throw new Error("Invalid committed traversal charge");
  }
  return {
    repair: { limit: repair, used, remaining: repair - used },
    ...(replan === undefined
      ? {}
      : { replan: { limit: replan, used: replans, remaining: replan - replans } }),
    run: { limit: run, used: spent, remaining: run - spent },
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
