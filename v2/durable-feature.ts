import type { PhaseHandler } from "@earendil-works/pi-durable";
import { acceptanceBinding, verifyDelivery } from "./acceptance.js";
import { requireBinding } from "./bindings.js";
import type { DeliveryPhase } from "./durable-delivery.js";
import type { DeliveryResult } from "./durable-result.js";
import { finished } from "./durable-result.js";
import { assessFeature, featureBinding } from "./feature.js";
import { RoleCompletion } from "./inference-denial.js";
import { pilotBudgetedRole } from "./pilot-auth.js";
import { requiresArchitecture } from "./risk.js";
import { type RunState, readRun, readTransactionalRun, writeRun } from "./workflow-state.js";

/** Rechecks the committed candidate and the original assessment before dispatch and publication. */
function currentFeature(state: RunState, binding: ReturnType<typeof featureBinding>) {
  if (
    !requiresArchitecture(state.admission.risk.level) ||
    state.admission.pilot ||
    !binding.invocationId
  ) {
    throw new Error("Invalid feature assessment route");
  }
  const final = verifyDelivery(state);
  requireBinding(
    binding,
    featureBinding(state.admission, final, binding.invocationId),
    "Feature checkpoint",
  );
  if (final.feature) {
    throw new Error("Feature assessment already committed");
  }
  return final;
}

/** Runs one fresh assessment and commits its observations and disposition together. */
export const featureDelivery: PhaseHandler<
  null,
  Extract<DeliveryPhase, { phase: "feature" }>,
  DeliveryPhase,
  DeliveryResult,
  object
> = async (task, runtime, context) => {
  const { binding } = task.state.checkpoint;
  const state = await readRun(runtime, runtime.conversationId, context);
  const final = currentFeature(state, binding);
  const result = await pilotBudgetedRole(state, runtime, context, (inputs) =>
    assessFeature(inputs, final, binding),
  );
  if (result.kind !== RoleCompletion.Completed) {
    return;
  }
  await runtime.commit(async (tx) => {
    const current = await readTransactionalRun(tx, runtime.conversationId);
    const attempt = currentFeature(current, binding);
    attempt.feature = result.value;
    const passed = result.value.scenarios?.every((item) => item.passed);
    const terminal = passed
      ? finished(current, acceptanceBinding(current))
      : finished(current, null, "Independent feature assessment did not pass");
    await writeRun(tx, runtime.conversationId, current);
    return terminal;
  }, context);
};
