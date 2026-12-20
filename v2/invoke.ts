import { randomUUID } from "node:crypto";
import type { EffectiveScenario } from "../src/controller/intake/scenarios.js";
import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import type { Invocation } from "./bindings.js";
import type { NamedCheck } from "./check.js";
import { dispatch, type initializePi, openRole, type Role } from "./roles.js";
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
  try {
    return { ...(await dispatch(session, role, prompt)), invocationId: id };
  } finally {
    session.dispose();
  }
}
