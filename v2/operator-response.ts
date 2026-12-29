import type { Context } from "@earendil-works/chord/context";
import type { Conversation } from "@earendil-works/pi-durable";
import { artifactDigest } from "./bindings.js";
import { type ExhaustionRequest, requireExhaustion } from "./exhaustion.js";
import { Budget, budgetSummary } from "./inference-budget.js";
import { type PlanRequest, requirePlanDecision } from "./plan-decision.js";
import {
  DecisionKind,
  OperatorDecision,
  type RunState,
  readTransactionalRun,
  writeRun,
} from "./workflow-state.js";

/** A local decision can carry private written feedback alongside its scoped command. */
export type OperatorInput = string | { token: string; feedback: string };
const feedbackLimitBytes = 2048;

/** Both local requests carry the same versioned response and use a single native signal. */
type ScopedRequest = PlanRequest | ExhaustionRequest;

/** Preserves the exact response, rejecting unsupported feedback before signaling. */
function response(input: OperatorInput): { token: string; feedback?: string } {
  if (typeof input === "string") {
    return { token: input };
  }
  if (!input.feedback.trim() || Buffer.byteLength(input.feedback) > feedbackLimitBytes) {
    throw new Error("Feedback must contain text within the permitted byte limit");
  }
  return input;
}

/** Identifies a retry of a committed choice without releasing a later request. */
export function replayScopedDecision(state: RunState, input: OperatorInput | undefined) {
  if (input === undefined) {
    return;
  }
  const { token, feedback } = response(input);
  const prior = state.decisions.find(
    (item) =>
      (item.kind === DecisionKind.Plan || item.kind === DecisionKind.Exhaustion) &&
      token.endsWith(`:${item.token}`),
  );
  if (!prior) {
    return;
  }
  if (token !== `${prior.action}:${prior.token}` || prior.feedback !== feedback) {
    throw new Error(
      prior.kind === DecisionKind.Plan
        ? "Conflicting Plan decision"
        : "Conflicting Review decision",
    );
  }
  return prior;
}

/** Only the exact response committed with this request's native signal may release it. */
export function recordedResponse(state: RunState, pending: ScopedRequest, digest: string) {
  const recorded = state.decisions.find(
    (item) => item.kind === pending.kind && item.token === pending.token,
  );
  if (!recorded || digest !== artifactDigest(recorded)) {
    throw new Error(
      pending.kind === DecisionKind.Plan
        ? "Plan decision changed after signaling"
        : "Review decision changed after signaling",
    );
  }
  return recorded;
}

/** Records the response alongside its native signal before scheduling, even if the CLI exits. */
export async function deliverScopedDecision(
  root: Conversation,
  pending: ScopedRequest,
  input: OperatorInput,
  checkpoint: unknown,
  context: Context,
) {
  const { token, feedback } = response(input);
  await root.commit(async (tx) => {
    const state = await readTransactionalRun(tx, root.id);
    const { remaining } = budgetSummary(await tx.doc(Budget, root.id));
    const action =
      pending.kind === DecisionKind.Plan
        ? requirePlanDecision(state, pending, token, checkpoint, remaining)
        : requireExhaustion(state, pending, token, checkpoint, remaining);
    if (replayScopedDecision(state, input)) {
      return;
    }
    const record = { ...pending, action, ...(feedback === undefined ? {} : { feedback }) };
    const delivered = await tx.signal(pending.taskId, OperatorDecision, pending.token, {
      token: artifactDigest(record),
    });
    if (delivered !== "delivered") {
      throw new Error("Operator decision signal refused");
    }
    state.decisions.push(record);
    await writeRun(tx, root.id, state);
    return delivered;
  }, context);
}
