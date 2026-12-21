import { randomUUID } from "node:crypto";
import { defineSignal, defineTask } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { SignalKind, TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { budgetAccess } from "./inference-access.js";
import { ReservationStatus, readBudget } from "./inference-budget.js";
import { bindInference } from "./inference-transport.js";
import { dispatch, MessageRole, openProbeRole, Role } from "./roles.js";
import {
  currentSubscriptionRoute,
  probePrompt,
  type SubscriptionRoute,
  subscriptionRoute,
} from "./subscription-policy.js";
import { initializeSubscription, type SubscriptionBlock } from "./subscription-session.js";

/** The native task carries its original local profile and one approved run identity. */
export interface ProbeAdmission {
  runId: string;
  directory: string;
  profile: string;
  route: SubscriptionRoute;
}

export const ProbeFailure = {
  Interrupted: "submission_outcome_unresolved",
  Failed: "subscription_turn_failed",
  UsageMissing: "observed_usage_missing",
} as const;

/** Safe typed task failure reasons; provider text and raw responses are deliberately omitted. */
type ProbeFailure = (typeof ProbeFailure)[keyof typeof ProbeFailure];

/** Rehydrated native checkpoint; only an explicit resume can wake an authentication stop. */
type ProbePhase =
  | { phase: "probe"; invocationId: string }
  | { phase: "reauthenticate"; token: string; blocker: SubscriptionBlock; invocationId: string };

/** Minimal successful receipt. All per-send evidence resides in the native Budget document. */
export interface ProbeReceipt {
  invocationId: string;
  sessionId: string;
  sendId: string;
  sdk: string;
}

export const ProbeRetry = defineSignal({
  name: "sdlc.subscription-retry",
  version: 1,
  schema: obj({ token: str() }),
});

/** Produces a native failure carrying a safe reason alongside existing budget evidence. */
function failed(reason: ProbeFailure) {
  return {
    status: TaskStatus.Terminal,
    outcome: { status: TaskOutcomeStatus.Failed, error: { message: reason, detail: { reason } } },
  } as const;
}

export const SubscriptionTask = defineTask<ProbeAdmission, ProbePhase, ProbeReceipt>({
  name: "sdlc.subscription-qualification",
  version: 1,
  initial: () => ({ phase: "probe", invocationId: randomUUID() }),
  phases: {
    probe: async (task, runtime, context) => {
      const { invocationId } = task.state.checkpoint;
      if (!currentSubscriptionRoute(task.input.route)) {
        await runtime.commit(() => failed(ProbeFailure.Failed), context);
        return;
      }
      const budget = await readBudget(runtime, runtime.conversationId, context);
      if (budget.remaining === 0) {
        // A persisted reservation is authoritative, even if native restart count is zero.
        // Do not resolve credentials or reopen a session after the only send may have happened.
        await runtime.commit(() => failed(ProbeFailure.Interrupted), context);
        return;
      }
      const initialized = await initializeSubscription(task.input.profile, runtime.signal);
      if (initialized.blocker !== undefined) {
        const blocker = initialized.blocker;
        const token = randomUUID();
        await runtime.commit(
          () => ({
            status: TaskStatus.Sleeping,
            signals: [ProbeRetry.key(token)],
            checkpoint: {
              phase: "reauthenticate",
              token,
              blocker,
              invocationId,
            },
          }),
          context,
        );
        return;
      }
      const { pi } = initialized;
      const session = await openProbeRole(pi, task.input.directory);
      let unbind: (() => void) | undefined;
      let aborting: Promise<void> | undefined;
      const abort = () => {
        aborting = session.abort();
      };
      try {
        runtime.signal.throwIfAborted();
        runtime.signal.addEventListener("abort", abort, { once: true });
        unbind = bindInference(
          session,
          budgetAccess(runtime, context),
          Role.SubscriptionProbe,
          invocationId,
          subscriptionRoute.endpoint,
        );
        const receipt = await dispatch(session, Role.SubscriptionProbe, probePrompt);
        const assistant = session.messages.at(-1);
        const spent = await readBudget(runtime, runtime.conversationId, context);
        const send = spent.reservations.find((item) => item.status === ReservationStatus.Settled);
        if (
          !send ||
          spent.settled !== 1 ||
          spent.held !== 0 ||
          send.invocationId !== invocationId ||
          send.sessionId !== receipt.sessionId ||
          receipt.initialMessages !== 0 ||
          receipt.tools.length > 0 ||
          receipt.toolEvents.length > 0 ||
          receipt.thinking !== subscriptionRoute.effort ||
          receipt.response?.trim() !== "READY" ||
          assistant?.role !== MessageRole.Assistant ||
          assistant.rawStopReason !== "completed"
        ) {
          await runtime.commit(() => failed(ProbeFailure.Failed), context);
          return;
        }
        if (
          !send.usage ||
          send.usage.totalTokens <= 0 ||
          send.usage.output <= 0 ||
          spent.observedResponses !== 1
        ) {
          await runtime.commit(() => failed(ProbeFailure.UsageMissing), context);
          return;
        }
        await runtime.commit(
          () => ({
            status: TaskStatus.Terminal,
            outcome: {
              status: TaskOutcomeStatus.Completed,
              result: {
                invocationId,
                sessionId: receipt.sessionId,
                sendId: send.sendId,
                sdk: receipt.sdk,
              },
            },
          }),
          context,
        );
      } catch {
        runtime.signal.throwIfAborted();
        const spent = await readBudget(runtime, runtime.conversationId, context);
        await runtime.commit(
          () => failed(spent.held > 0 ? ProbeFailure.Interrupted : ProbeFailure.Failed),
          context,
        );
      } finally {
        runtime.signal.removeEventListener("abort", abort);
        unbind?.();
        await aborting;
        session.dispose();
        await pi.modelRuntime.settleCredentialWrites();
      }
    },
    reauthenticate: async (task, runtime, context) => {
      const { token, invocationId } = task.state.checkpoint;
      const retry = await runtime.readSignal(ProbeRetry, token, context);
      if (retry?.kind !== SignalKind.Value || retry.value.token !== token) {
        throw new Error("Incompatible subscription retry");
      }
      await runtime.commit(
        () => ({
          status: TaskStatus.Running,
          checkpoint: { phase: "probe", invocationId },
        }),
        context,
      );
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(
      () => ({ status: TaskStatus.Terminal, outcome: { status: TaskOutcomeStatus.Aborted } }),
      context,
    ),
});
