import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type { EffectiveScenario } from "../src/controller/intake/scenarios.js";
import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import type { Invocation } from "./bindings.js";
import type { NamedCheck } from "./check.js";
import { type BudgetAccess, type BudgetWriter, budgetAccess } from "./inference-access.js";
import { InferenceDeniedError } from "./inference-denial.js";
import { bindInference } from "./inference-transport.js";
import { dispatch, initializePi, openRole, type Role } from "./roles.js";
import type { Admission } from "./workflow-state.js";
/** The approved immutable context shared by every role and independent check in one run. */
export interface DeliveryInputs {
  runId: string;
  directory: string;
  root: string;
  base: string;
  original: string;
  task: ReadyIntakeTask;
  requirements: readonly EffectiveScenario[];
  artifacts: readonly string[];
  requirementsDigest: string;
  checks: readonly NamedCheck[];
  protectedPaths: readonly string[];
  pi: Awaited<ReturnType<typeof initializePi>>;
  budget: BudgetAccess;
  endpoint: string;
}

/** Opens the admitted SDK profile and attaches the current native task's reservation access. */
export async function deliveryInputs(
  admission: Admission,
  runtime: BudgetWriter,
  context: Context,
): Promise<DeliveryInputs> {
  return {
    ...admission,
    budget: budgetAccess(runtime, context),
    pi: await initializePi(admission.profile, admission.model),
  };
}
/** Evidence from a native Pi session, with a distinct application invocation identity. */
export type RoleReceipt = Awaited<ReturnType<typeof dispatch>> & { invocationId: string };

/** Creates the application identity for one native Pi role or named check invocation. */
export function invocation(inputs: DeliveryInputs): Invocation {
  return {
    runId: inputs.runId,
    invocationId: randomUUID(),
    requirementsDigest: inputs.requirementsDigest,
  };
}

/** Opens, runs and disposes one fresh Pi session with the admitted role's candidate permissions. */
export async function invokeRole(
  inputs: DeliveryInputs,
  root: string,
  role: Role,
  scope: readonly string[],
  id: string,
  prompt: string,
): Promise<RoleReceipt> {
  const session = await openRole(inputs.pi, root, role, scope, inputs.protectedPaths).catch(
    (error: unknown) => {
      throw new Error("Pi initialization failed", { cause: error });
    },
  );
  let aborting: Promise<void> | undefined;
  let unbind: (() => void) | undefined;
  // Native Durable close aborts the native AgentSession and waits for its task to finish.
  const abort = () => {
    aborting = session.abort();
  };
  try {
    unbind = bindInference(session, inputs.budget, role, id, inputs.endpoint);
    inputs.budget.signal.throwIfAborted();
    inputs.budget.signal.addEventListener("abort", abort, { once: true });
    return { ...(await dispatch(session, role, prompt)), invocationId: id };
  } catch (error) {
    const denial = inputs.budget.denial();
    if (denial) {
      throw new InferenceDeniedError(denial, error);
    }
    throw error;
  } finally {
    inputs.budget.signal.removeEventListener("abort", abort);
    unbind?.();
    await aborting;
    session.dispose();
  }
}
