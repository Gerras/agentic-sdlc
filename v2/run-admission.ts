import { dirname } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Conversation, Harness } from "@earendil-works/pi-durable";
import { artifactDigest, planInputs } from "./bindings.js";
import { requirePlanningScope } from "./delivery.js";
import { TaskOwner } from "./durable-contract.js";
import { DeliveryTask } from "./durable-delivery.js";
import { Budget, type Reservation } from "./inference-budget.js";
import type { readSavedPlan } from "./plan-source.js";
import { attachStart, findStart, type StartReservation } from "./start-catalog.js";
import { type Admission, Run, RunStatus, writeRun } from "./workflow-state.js";

/** A reserved start carries a lazy preparation action executed only by the owning run process. */
export interface ReservedStart {
  reservation: StartReservation;
  directory: string;
  prepare: () => Promise<{
    admission: Admission;
    inherited?: Reservation[] | undefined;
    saved?: Awaited<ReturnType<typeof readSavedPlan>> | undefined;
  }>;
}

/** Checks the catalog's immutable identity against the authoritative run admission. */
export function requireReservation(admission: Admission, reservation: StartReservation) {
  const granted = admission.awaitExhaustionDecision ? admission.traversalLimits?.run : undefined;
  if (granted !== reservation.exhaustionTraversalLimit) {
    throw new Error("Invalid admitted traversal limits");
  }
  if (
    (admission.draftSource && artifactDigest(admission.draftSource)) !== reservation.draftDigest ||
    admission.planningOnly !== reservation.planningOnly ||
    admission.planSource?.runId !== reservation.fromPlan ||
    (admission.awaitPlanApproval ? admission.traversalLimits?.run : undefined) !==
      reservation.planTraversalLimit ||
    admission.runId !== reservation.runId ||
    admission.startFingerprint !== reservation.fingerprint ||
    admission.requestKey !== reservation.requestKey ||
    admission.project !== reservation.project ||
    admission.change !== reservation.change
  ) {
    throw new Error("Stored run does not match reserved start");
  }
  if (
    !admission.storeIdentity ||
    (reservation.storeIdentity !== null && admission.storeIdentity !== reservation.storeIdentity)
  ) {
    throw new Error("Reserved run store identity changed");
  }
}

/** Checks and attaches native dispatch identity before the owning process may resume a cataloged Run. */
export async function bindReservedRun(admission: Admission) {
  if (!admission.startFingerprint || !admission.storeIdentity) {
    throw new Error("Missing reserved run identity");
  }
  const directory = dirname(admission.directory);
  const reservation = await findStart(directory, admission.runId);
  requireReservation(admission, reservation);
  await attachStart(directory, reservation, admission.storeIdentity);
}

/** Creates the native workflow intent once under the run's exclusive SQLite writer.
 * A retained start with an existing intent only observes it; explicit resume advances it.
 */
export async function admitRun(
  harness: Harness,
  root: Conversation,
  start: ReservedStart | undefined,
  context: Context,
) {
  if (!start || (await harness.snapshot(Run, root.id, context))?.state) {
    return false;
  }
  const current = await findStart(dirname(start.directory), start.reservation.runId);
  if (current.storeIdentity !== null || current.fingerprint !== start.reservation.fingerprint) {
    throw new Error("Reserved run store identity changed");
  }
  const { admission, saved, inherited } = await start.prepare();
  requireReservation(admission, start.reservation);
  if (admission.planningOnly || saved) {
    requirePlanningScope(admission);
  }
  if (saved && saved.source.inputsDigest !== planInputs(admission)) {
    throw new Error("Saved Plan inputs do not match this delivery");
  }
  await root.commit(async (tx) => {
    const doc = await tx.doc(Run, root.id);
    if (doc.state !== null) {
      throw new Error("Run already admitted");
    }
    const budget = await tx.doc(Budget, root.id);
    budget.maximumSubmissions = admission.maximumSubmissions;
    budget.reservations = saved?.reservations ?? inherited ?? [];
    const workflowTask = await tx.createTask(DeliveryTask, null, {
      ownership: { kind: TaskOwner.Conversation },
    });
    await writeRun(tx, root.id, {
      admission,
      ...(saved && { plan: saved.plan }),
      workflowTask,
      status: RunStatus.Running,
      attempts: [],
      repairs: 0,
      executions: [],
      implementations: [],
      decisions: [],
    });
  }, context);
  return true;
}
