import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type { EffectiveScenario } from "../src/controller/intake/scenarios.js";
import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import type { Invocation } from "./bindings.js";
import type { NamedCheck } from "./check.js";
import type { DiscoveryInputs } from "./discovery.js";
import type { DraftSource } from "./draft-intake.js";
import { grantImplementationWrite } from "./implementation-state.js";
import { type BudgetAccess, type BudgetWriter, budgetAccess } from "./inference-access.js";
import {
  InferenceDenial,
  InferenceDeniedError,
  UnresolvedInferenceError,
} from "./inference-denial.js";
import { bindInference } from "./inference-transport.js";
import { routeDigest } from "./pi-model.js";
import { type PilotAdmission, pilotFile } from "./pilot-admission.js";
import { pilotPrivatePaths } from "./pilot-prompt.js";
import type { PlanSource } from "./plan-source.js";
import { RiskStopped, type TaskRisk, writeRisk } from "./risk.js";
import { stopWriter } from "./risk-stop.js";
import { type RoleActivitySink, type RoleObservation, roleActivityKey } from "./role-activity.js";
import { dispatch, initializePi, MessageRole, openRole, Role } from "./roles.js";

import { type Admission, grantRepairWrite, type WriterExecution } from "./workflow-state.js";
/** The approved immutable context shared by every role and independent check in one run. */
export interface DeliveryInputs {
  planSource?: PlanSource;
  draftSource?: DraftSource;
  runId: string;
  directory: string;
  project: string;
  root: string;
  base: string;
  original: string;
  task: ReadyIntakeTask;
  occupiedTaskIds?: readonly string[];
  requirements: readonly EffectiveScenario[];
  artifacts: readonly string[];
  requirementsDigest: string;
  risk: TaskRisk;
  checks: readonly NamedCheck[];
  protectedPaths: readonly string[];
  pi: Awaited<ReturnType<typeof initializePi>>;
  budget: BudgetAccess;
  grantWrite: (root: string, role: Role, execution?: WriterExecution) => Promise<void>;
  stopWriter: (
    role: Role,
    execution: WriterExecution,
    path: string,
    tree?: string,
  ) => Promise<void>;
  endpoint: string;
  pilot?: PilotAdmission;
  activity?: RoleActivitySink;
}

/** Opens the admitted SDK profile and attaches the current native task's reservation access. */
export async function deliveryInputs(
  admission: Admission,
  runtime: BudgetWriter,
  context: Context,
  prepared?: Awaited<ReturnType<typeof initializePi>>,
): Promise<DeliveryInputs> {
  if (admission.pilot && !prepared) {
    throw new InferenceDeniedError(
      InferenceDenial.Exhausted,
      new Error("Subscription budget exhausted before role dispatch"),
    );
  }
  const activity = context.value(roleActivityKey);
  const pi = prepared ?? (await initializePi(admission.profile, admission.model));
  if (admission.modelDigest && routeDigest(pi.model) !== admission.modelDigest) {
    throw new Error("Admitted qualification model route changed");
  }
  return {
    ...admission,
    ...(activity ? { activity } : {}),
    budget: budgetAccess(runtime, context),
    stopWriter: (role, execution, path, tree) =>
      runtime.commit(
        (tx) => stopWriter(tx, runtime.conversationId, role, execution, path, tree),
        context,
      ),
    grantWrite: async (root, role, execution) => {
      runtime.signal.throwIfAborted();
      if (!execution || execution.root !== root) {
        throw new Error("Missing or incompatible writer generation");
      }
      await runtime.commit(async (tx) => {
        if (role === Role.Repair) {
          await grantRepairWrite(tx, runtime.conversationId, execution);
        } else if (role === Role.Implementer) {
          await grantImplementationWrite(tx, runtime.conversationId, execution);
        } else {
          throw new Error("Read-only role cannot receive a mutation grant");
        }
        return undefined;
      }, context);
      runtime.signal.throwIfAborted();
    },
    pi,
  };
}
/** Evidence from a native Pi session, its worker grant and distinct invocation identity. */
export type RoleReceipt = Awaited<ReturnType<typeof dispatch>> & {
  invocationId: string;
  worker: {
    binary: string;
    root: string;
    writeScope: readonly string[];
    readScope?: readonly string[];
    protectedPaths: readonly string[];
    permission: boolean;
    environment: readonly string[];
  };
};

/** Binds a Pi role or named check to its reserved invocation, allocating one for new work. */
export function invocation(
  inputs: Pick<DeliveryInputs, "runId" | "requirementsDigest">,
  invocationId: string = randomUUID(),
): Invocation {
  return {
    runId: inputs.runId,
    invocationId,
    requirementsDigest: inputs.requirementsDigest,
  };
}

/** Opens, runs and disposes one fresh Pi session with the admitted role's candidate permissions. */
export async function invokeRole(
  inputs: DeliveryInputs | DiscoveryInputs,
  root: string,
  role: Role,
  scope: readonly string[],
  id: string,
  prompt: string,
  execution?: WriterExecution,
): Promise<RoleReceipt> {
  const observation: RoleObservation | undefined = inputs.activity
    ? { sink: inputs.activity, approvedPaths: new Map() }
    : undefined;
  if ("discoveryFiles" in inputs && (role !== Role.Planner || scope.length > 0 || execution)) {
    throw new Error("Discovery requires the read-only planner");
  }
  let stopped = false;
  const session = await openRole(
    inputs.pi,
    root,
    role,
    scope,
    inputs.protectedPaths,
    "grantWrite" in inputs ? () => inputs.grantWrite(root, role, execution) : undefined,
    Boolean(inputs.pilot),
    observation,
    execution && "stopWriter" in inputs
      ? async (path) => {
          if (writeRisk(inputs, path)) {
            try {
              await inputs.stopWriter(role, execution, path);
              stopped = true;
              throw new RiskStopped();
            } finally {
              abort();
            }
          }
        }
      : undefined,
    "discoveryFiles" in inputs ? inputs.discoveryFiles : undefined,
    "draftSource" in inputs ? inputs.draftSource?.readScope : undefined,
  ).catch((error: unknown) => {
    throw new Error("Pi initialization failed", inputs.pilot ? undefined : { cause: error });
  });
  let aborting: Promise<void> | undefined;
  let unbind: (() => void) | undefined;
  // Native Durable close aborts the native AgentSession and waits for its task to finish.
  const abort = () => {
    aborting ??= session.abort();
  };
  try {
    const pilot = inputs.pilot
      ? {
          role,
          prompt,
          tools: session.getActiveToolNames(),
          privatePaths: pilotPrivatePaths(
            inputs.root,
            root,
            inputs.directory,
            inputs.project,
            inputs.pi.profile,
          ),
        }
      : undefined;
    unbind = bindInference(session, inputs.budget, role, id, inputs.endpoint, pilot);
    inputs.budget.signal.throwIfAborted();
    inputs.budget.signal.addEventListener("abort", abort, { once: true });
    const receipt = await dispatch(session, role, prompt, observation);
    if (stopped) {
      throw new RiskStopped();
    }
    const assistant = session.messages.at(-1);
    if (
      inputs.pilot &&
      (assistant?.role !== MessageRole.Assistant || assistant.rawStopReason !== "completed")
    ) {
      throw new Error("Incomplete subscription role");
    }
    return {
      ...receipt,
      invocationId: id,
      worker: {
        binary: process.execPath,
        root,
        writeScope: scope,
        ...(inputs.pilot ? { readScope: [pilotFile] } : {}),
        ...("draftSource" in inputs &&
          inputs.draftSource && { readScope: inputs.draftSource.readScope }),
        protectedPaths: inputs.protectedPaths,
        permission: true,
        environment: process.platform === "win32" ? ["SystemRoot"] : [],
      },
    };
  } catch (error) {
    if (stopped) {
      throw new RiskStopped();
    }
    const safeError = inputs.pilot ? new Error("Native subscription role failed") : error;
    const denial = inputs.budget.denial();
    if (denial) {
      throw new InferenceDeniedError(denial, safeError, inputs.budget.unresolved());
    }
    const unresolved = inputs.budget.unresolved();
    if (unresolved && !inputs.budget.signal.aborted) {
      throw new UnresolvedInferenceError(unresolved, safeError);
    }
    throw safeError;
  } finally {
    inputs.budget.signal.removeEventListener("abort", abort);
    unbind?.();
    await aborting;
    session.dispose();
    if (inputs.pilot) {
      await inputs.pi.modelRuntime.settleCredentialWrites();
    }
  }
}
