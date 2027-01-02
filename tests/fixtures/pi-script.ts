import assert from "node:assert/strict";
import {
  type FirstReview,
  messageText,
  missingScenario,
  object,
  type ProviderMode,
  promptRole,
} from "./pi-script-input.js";
import { architectureReply, planReply } from "./pi-script-plan.js";
import { requestReply } from "./pi-script-request.js";
import { type FeatureFault, featureReply, reviewReply } from "./pi-script-review.js";
import { implementScript, repairReply } from "./pi-script-writer.js";

export { missingScenario, type ProviderMode };

/** Routes each provider turn while keeping the original Plan and Review local to this run. */
export function deliveryScript(
  mode: ProviderMode,
  metadata: readonly object[],
  finding?: string,
  featureFault?: FeatureFault,
) {
  let plan: unknown;
  const first: FirstReview = { candidate: undefined, checks: undefined, review: undefined };
  const implement = implementScript(metadata);
  return (data: Record<string, unknown>) => {
    assert.ok(Array.isArray(data.messages) && Array.isArray(data.tools));
    const messages = data.messages.map(object);
    const users = messages.filter((message) => message.role === "user");
    assert.equal(users.length, 1);
    const user = users[0];
    assert.ok(user);
    const text = messageText(user);
    if (mode === "request" && text.startsWith("{")) {
      return requestReply(data.tools, messages, text);
    }
    const newline = text.indexOf("\n");
    assert.ok(newline > 0);
    const request = object(JSON.parse(text.slice(newline + 1)));
    const binding = object(request.binding);
    const role = promptRole(text);
    if (mode === "pilot-plan") {
      assert.equal(role, "plan", "The pilot qualification must stop before Implement");
    }
    const readOnly =
      role === "architecture" || role === "plan" || role === "review" || role === "feature";
    assert.deepEqual(
      data.tools.map((value: unknown) => object(object(value).function).name).sort(),
      readOnly ? ["read"] : ["edit", "read", "write"],
    );
    const followup = messages.some((message) => message.role === "tool");
    const toolResult = (id: string) => messages.find((message) => message.tool_call_id === id);
    if (role !== "plan" && role !== "architecture" && role !== "feature") {
      assert.ok(request.plan);
      if (plan) {
        assert.deepEqual(request.plan, plan);
      } else {
        plan = request.plan;
      }
    }

    const turn = { mode, request, binding, text, messages, followup, toolResult };
    switch (role) {
      case "architecture":
        return architectureReply(turn);
      case "plan":
        return planReply(turn);
      case "implement":
        return implement(turn);
      case "review":
        return reviewReply(turn, first, finding);
      case "feature":
        return featureReply(turn, featureFault);
      case "repair":
        return repairReply(turn, first, metadata);
    }
  };
}
