import type { Admission, RunState } from "./workflow-state.js";

const defaultLimits = { repair: 1, run: 1 } as const;
const exhaustionLimits = { ...defaultLimits, replan: 1 } as const;

/** Pins an independent replan allowance for the opted-in gate within the original run ceiling. */
export function resolveTraversalLimits(
  awaitExhaustionDecision: boolean,
): Admission["traversalLimits"] {
  return awaitExhaustionDecision ? exhaustionLimits : defaultLimits;
}

/** Refuses an unsupported or missing policy before the owner dispatches any work. */
export function requireTraversalLimits(admission: Admission) {
  const limits = admission.traversalLimits;
  const expected = resolveTraversalLimits(admission.awaitExhaustionDecision);
  if (
    limits?.repair !== expected.repair ||
    limits.run !== expected.run ||
    limits.replan !== expected.replan ||
    (admission.pilot && admission.awaitExhaustionDecision)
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
  if (!Number.isSafeInteger(used) || used < 0 || used > repair || used > run) {
    throw new Error("Invalid committed Repair charge");
  }
  if (replan !== undefined && (!Number.isSafeInteger(replan) || replan < 1)) {
    throw new Error("Invalid admitted traversal limits");
  }
  return {
    repair: { limit: repair, used, remaining: repair - used },
    ...(replan === undefined ? {} : { replan: { limit: replan, used: 0, remaining: replan } }),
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
