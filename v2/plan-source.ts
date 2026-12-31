import { artifactDigest } from "./bindings.js";
import { DeliveryTaskKind, TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { ReservationStatus } from "./inference-budget.js";
import { Role } from "./roles.js";
import { HistoryStatus, readStoredRun } from "./run-history.js";
import { findStart } from "./start-catalog.js";
import { type Admission, RunStatus } from "./workflow-state.js";

/** Compares the immutable authority for two runs, excluding their distinct workspaces and keys. */
export function planInputs(admission: Admission) {
  return artifactDigest({
    project: admission.project,
    base: admission.base,
    original: admission.original,
    requirementsDigest: admission.requirementsDigest,
    protectedPaths: admission.protectedPaths,
    profile: admission.profile,
    model: admission.model,
    modelDigest: admission.modelDigest,
    endpoint: admission.endpoint,
    maximumSubmissions: admission.maximumSubmissions,
    traversalLimits: admission.traversalLimits,
  });
}

/** Imports only a completed planning task from the same trusted state root, never a report. */
export async function readSavedPlan(directory: string, runId: string) {
  const reservation = await findStart(directory, runId);
  if (!reservation.planningOnly || !reservation.storeIdentity) {
    throw new Error("Expected a completed planning-only run");
  }
  const stored = await readStoredRun(directory, reservation);
  if (stored.status !== HistoryStatus.Admitted) {
    throw new Error("Saved Plan store is unavailable");
  }
  const { state, task, budget } = stored;
  const { admission, plan } = state;
  if (
    task.kind !== DeliveryTaskKind ||
    task.version !== 1 ||
    task.owner !== undefined ||
    task.state.status !== TaskStatus.Terminal ||
    task.state.outcome.status !== TaskOutcomeStatus.Completed ||
    state.status !== RunStatus.Planned ||
    !plan ||
    !task.state.outcome.result ||
    !("invocationId" in task.state.outcome.result)
  ) {
    throw new Error("Expected a completed planning-only run");
  }
  const { receipt } = plan;
  if (
    budget.settled === 0 ||
    budget.held > 0 ||
    budget.remaining <= 0 ||
    budget.reservations.some(
      (item) =>
        item.role !== Role.Planner ||
        item.invocationId !== receipt.invocationId ||
        item.sessionId !== receipt.sessionId ||
        item.endpoint !== admission.endpoint ||
        `${item.provider}/${item.model}` !== admission.model ||
        (item.status !== ReservationStatus.Settled && item.status !== ReservationStatus.Released),
    )
  ) {
    throw new Error("Saved Plan has incompatible spend or no remaining submissions");
  }
  return {
    plan,
    reservations: budget.reservations,
    source: {
      ...task.state.outcome.result,
      workflowTask: task.id,
      inputsDigest: planInputs(admission),
      receiptDigest: artifactDigest(plan),
      inheritedCount: budget.reservations.length,
      reservationsDigest: artifactDigest(budget.reservations),
    },
  };
}

/** Pins the original producer, evidence and charged submissions in the new local admission. */
export type PlanSource = Awaited<ReturnType<typeof readSavedPlan>>["source"];
