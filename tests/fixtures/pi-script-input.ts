import assert from "node:assert/strict";

export type ProviderMode =
  | "pilot-plan"
  | "approve"
  | "isolation"
  | "implement-handoff"
  | "wrong-digest"
  | "reject"
  | "bad-edit"
  | "repair"
  | "durable-repair"
  | "correct-first"
  | "deferred-fails"
  | "stale-review"
  | "repair-reject"
  | "wrong-finding"
  | "missing-review-binding"
  | "missing-plan"
  | "wrong-plan"
  | "missing-check";

export const missingScenario = "quantity#Preserve%20blank/Missing%20quantity";

/** Narrows controlled provider requests without relying on an application-side test binding. */
export function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  // Every field is validated where the scripted provider reads it.
  return value as Record<string, unknown>;
}

/** Reads the user text from the real OpenAI-compatible request. */
export function messageText(message: Record<string, unknown>) {
  if (typeof message.content === "string") {
    return message.content;
  }
  assert.ok(Array.isArray(message.content));
  return message.content
    .map((part: unknown) => {
      const text = object(part).text;
      assert.equal(typeof text, "string");
      return text;
    })
    .join("");
}

/** Builds one native tool call in the controlled provider's streamed wire shape. */
export function tool(id: string, name: string, args: object, index = 0) {
  return { index, id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

/** Selects the implementation text for the adopting fixture's two quantity scenarios. */
export function implementationText(mode: ProviderMode) {
  switch (mode) {
    case "durable-repair":
    case "repair":
    case "stale-review":
    case "repair-reject":
    case "wrong-finding":
    case "deferred-fails":
      return "return String(quantity ?? 0);";
    case "correct-first":
      return 'return quantity === undefined ? "" : String(quantity);';
    case "bad-edit":
      return 'return "still wrong";';
    default:
      return "return String(quantity);";
  }
}

/** Identifies the fresh role from the production prompt's declared purpose. */
export function promptRole(text: string) {
  if (text.startsWith("Plan")) {
    return "plan";
  }
  if (text.startsWith("Independently review")) {
    return "review";
  }
  if (text.startsWith("Repair")) {
    return "repair";
  }
  return "implement";
}
