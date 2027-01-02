import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  type DocumentReader,
  defineDoc,
  type Tx,
} from "@earendil-works/pi-durable";
import { artifactDigest } from "./bindings.js";
import { InferenceDenial } from "./inference-denial.js";
import type { Role } from "./roles.js";
import type { Admission } from "./workflow-state.js";

export const SendAdmission = { Reserved: "reserved", Denied: "denied" } as const;

export const ReservationStatus = {
  Held: "held",
  Settled: "settled",
  Released: "released",
} as const;

/** Identity of the exact native role and qualified HTTP route consuming the budget. */
export type SendOrigin = {
  invocationId: string;
  sessionId: string;
  role: Role;
  endpoint: string;
  provider: string;
  model: string;
};

/** Usage reported by the native SDK after observing the complete provider stream. */
export type ObservedUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
};

/** A fetch can spend at most one submission; settled failures count as actual submissions. */
export type Reservation = SendOrigin & {
  sendId: string;
  maximumSubmissions: 1;
  status: (typeof ReservationStatus)[keyof typeof ReservationStatus];
  httpStatus: number | null;
  usage: ObservedUsage | null;
};

/** Admission and send receipts reside in the same native conversation store as workflow state. */
export type BudgetState = {
  maximumSubmissions: number;
  reservations: Reservation[];
};

const budgetDocumentKind = "sdlc.inference-budget";

export const Budget = defineDoc<BudgetState>({
  kind: budgetDocumentKind,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ maximumSubmissions: 0, reservations: [] }),
  checkpointWhen: () => true,
});

/** Computes the hard availability bound without treating a held reservation as observed usage. */
export function budgetSummary(state: Readonly<BudgetState>) {
  const held = state.reservations.filter((item) => item.status === ReservationStatus.Held).length;
  const settled = state.reservations.filter(
    (item) => item.status === ReservationStatus.Settled,
  ).length;
  const released = state.reservations.filter(
    (item) => item.status === ReservationStatus.Released,
  ).length;
  const observedUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  let observedResponses = 0;
  for (const item of state.reservations) {
    if (item.usage) {
      observedResponses += 1;
      observedUsage.input += item.usage.input;
      observedUsage.output += item.usage.output;
      observedUsage.cacheRead += item.usage.cacheRead;
      observedUsage.cacheWrite += item.usage.cacheWrite;
      observedUsage.totalTokens += item.usage.totalTokens;
    }
  }
  return {
    ...state,
    held,
    settled,
    released,
    remaining: state.maximumSubmissions - held - settled,
    observedResponses,
    observedUsage,
  };
}

/** Rechecks the original ceiling and inherited reservations before an owner resumes work. */
export function requireBudget(admission: Admission, budget: BudgetState) {
  if (budget.maximumSubmissions !== admission.maximumSubmissions) {
    throw new Error("Invalid admitted inference budget");
  }
  const source = admission.planSource ?? admission.draftSource;
  if (
    source &&
    (source.inheritedCount < 1 ||
      artifactDigest(budget.reservations.slice(0, source.inheritedCount)) !==
        source.reservationsDigest)
  ) {
    throw new Error(
      admission.draftSource
        ? "Approved draft reservations changed"
        : "Saved Plan reservations changed",
    );
  }
}

/** Reads only the current native budget document. */
export async function readBudget(reader: DocumentReader, id: ConversationId, context: Context) {
  const state = await reader.snapshot(Budget, id, context);
  if (!state) {
    throw new Error("Missing admitted inference budget");
  }
  return budgetSummary(state);
}

/** Reserves capacity atomically inside a native transaction before any transport I/O. */
export async function reserveSend(tx: Tx, id: ConversationId, origin: SendOrigin) {
  const budget = await tx.doc(Budget, id);
  if (budgetSummary(budget).remaining <= 0) {
    return { kind: SendAdmission.Denied, denial: InferenceDenial.Exhausted } as const;
  }
  if (
    budget.reservations.some(
      (item) => item.invocationId === origin.invocationId && item.status === ReservationStatus.Held,
    )
  ) {
    return { kind: SendAdmission.Denied, denial: InferenceDenial.Unresolved } as const;
  }
  const reservation: Reservation = {
    ...origin,
    sendId: randomUUID(),
    maximumSubmissions: 1,
    status: ReservationStatus.Held,
    httpStatus: null,
    usage: null,
  };
  budget.reservations.push(reservation);
  return { kind: SendAdmission.Reserved, sendId: reservation.sendId } as const;
}

/** Compares the normalized usage values independent of property ordering. */
function sameUsage(left: ObservedUsage | null, right: ObservedUsage | null) {
  if (!left || !right) {
    return left === right;
  }
  return (
    left.input === right.input &&
    left.output === right.output &&
    left.cacheRead === right.cacheRead &&
    left.cacheWrite === right.cacheWrite &&
    left.totalTokens === right.totalTokens
  );
}

/** Only an identified, still-held send can transition; exact settlement replays have no effect. */
export async function settleSend(
  tx: Tx,
  id: ConversationId,
  sendId: string,
  httpStatus: number,
  usage: ObservedUsage | null,
) {
  const budget = await tx.doc(Budget, id);
  const item = budget.reservations.find((entry) => entry.sendId === sendId);
  if (!item || item.status === ReservationStatus.Released) {
    throw new Error("Unknown or conflicting inference settlement");
  }
  if (item.status === ReservationStatus.Settled) {
    if (item.httpStatus !== httpStatus || !sameUsage(item.usage, usage)) {
      throw new Error("Unknown or conflicting inference settlement");
    }
    return;
  }
  item.status = ReservationStatus.Settled;
  item.httpStatus = httpStatus;
  item.usage = usage;
}

/** Releases a held send only when the caller proves native fetch was never entered. */
export async function releaseUnsent(tx: Tx, id: ConversationId, sendId: string) {
  const budget = await tx.doc(Budget, id);
  const item = budget.reservations.find((entry) => entry.sendId === sendId);
  if (!item || item.status === ReservationStatus.Settled) {
    throw new Error("Cannot release a submitted or unknown inference send");
  }
  item.status = ReservationStatus.Released;
}
