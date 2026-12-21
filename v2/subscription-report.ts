import type { TaskState } from "@earendil-works/pi-durable";
import { TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { ReservationStatus, type readBudget } from "./inference-budget.js";
import { Role } from "./roles.js";
import { currentSubscriptionRoute, type SubscriptionRoute } from "./subscription-policy.js";
import { SubscriptionBlock } from "./subscription-session.js";
import { ProbeFailure, type ProbeReceipt } from "./subscription-task.js";

const ProbeAction = {
  Reauthenticate: "Restore the dedicated Pi subscription and explicitly resume this run.",
  OriginalSupervisor: "Use the original qualified supervisor.",
  Inspect:
    "Inspect the committed submission and usage evidence. This run cannot resend a spent submission.",
} as const;

export const ProbeStatus = {
  Qualified: "qualified",
  Waiting: "waiting",
  Unverified: "unverified",
  BudgetBlocked: "budget_blocked",
} as const;

/** Validates only the persisted signal checkpoint needed to resume a previously blocked turn. */
export function waitingCheckpoint(checkpoint: unknown) {
  if (
    checkpoint &&
    typeof checkpoint === "object" &&
    "phase" in checkpoint &&
    checkpoint.phase === "reauthenticate" &&
    "token" in checkpoint &&
    typeof checkpoint.token === "string" &&
    "blocker" in checkpoint &&
    Object.values(SubscriptionBlock).some((value) => value === checkpoint.blocker)
  ) {
    return { token: checkpoint.token, blocker: checkpoint.blocker };
  }
  throw new Error("Invalid native subscription checkpoint");
}

/** Presents the native outcome and budget without raw provider messages or credentials. */
export function probeResult(
  state: TaskState<unknown, ProbeReceipt>,
  budget: Awaited<ReturnType<typeof readBudget>>,
  route: SubscriptionRoute,
) {
  if (state.status !== TaskStatus.Terminal && !currentSubscriptionRoute(route)) {
    return {
      status: ProbeStatus.Waiting,
      reason: "admitted_route_changed",
      action: ProbeAction.OriginalSupervisor,
    };
  }
  if (state.status === TaskStatus.Sleeping) {
    const waiting = waitingCheckpoint(state.checkpoint);
    return {
      status: ProbeStatus.Waiting,
      reason: waiting.blocker,
      action: ProbeAction.Reauthenticate,
    };
  }
  if (state.status !== TaskStatus.Terminal) {
    throw new Error("Subscription qualification stopped without native outcome");
  }
  const outcome = state.outcome;
  if (outcome.status === TaskOutcomeStatus.Completed) {
    const send = budget.reservations.find((item) => item.sendId === outcome.result.sendId);
    if (
      !send ||
      send.status !== ReservationStatus.Settled ||
      send.role !== Role.SubscriptionProbe ||
      send.provider !== route.provider ||
      send.model !== route.model ||
      send.endpoint !== route.endpoint ||
      send.invocationId !== outcome.result.invocationId ||
      send.sessionId !== outcome.result.sessionId ||
      !send.usage ||
      send.usage.totalTokens <= 0 ||
      send.usage.output <= 0 ||
      budget.settled !== route.maximumSubmissions ||
      budget.remaining !== 0 ||
      budget.observedResponses !== 1 ||
      outcome.result.sdk !== "1.7.0"
    ) {
      throw new Error("Invalid committed subscription qualification receipt");
    }
    return { status: ProbeStatus.Qualified, receipt: outcome.result };
  }
  const reason =
    outcome.status === TaskOutcomeStatus.Failed &&
    Object.values(ProbeFailure).some((value) => value === outcome.error.message)
      ? outcome.error.message
      : ProbeFailure.Failed;
  return {
    status:
      reason === ProbeFailure.Interrupted ? ProbeStatus.BudgetBlocked : ProbeStatus.Unverified,
    reason,
    action: ProbeAction.Inspect,
  };
}
