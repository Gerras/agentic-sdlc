import {
  assertRepairPrompt,
  type FirstReview,
  implementationText,
  object,
  repairText,
  type ScriptTurn,
  tool,
} from "./pi-script-input.js";
import { requestPath } from "./pi-script-request.js";

/** Sends the proposed edits followed by the same protected writes and optional isolation probes. */
function writerReply(
  turn: ScriptTurn,
  edits: ReturnType<typeof tool>[],
  metadata: readonly object[],
) {
  const { mode, request } = turn;
  if (
    mode === "request" ||
    mode === "high-approve" ||
    mode === "high-repair" ||
    mode === "high-missing" ||
    mode === "contract-repair"
  ) {
    return { delta: { tool_calls: edits }, finish: "tool_calls" };
  }
  const calls: object[] = [
    ...edits,
    tool(
      "denied_write",
      "write",
      { path: "checks/quantity.test.mjs", content: "throw new Error();" },
      edits.length,
    ),
  ];
  const checks = object(request.task).checks;
  if (Array.isArray(checks) && checks.includes("blank")) {
    // The initial handoff probe keeps its original wire index even with a marker edit.
    const blankIndex = edits[0]?.id === "initial_marker" ? 2 : edits.length + 1;
    calls.push(
      tool(
        "denied_blank",
        "write",
        { path: "checks/blank.test.mjs", content: "throw new Error();" },
        blankIndex,
      ),
    );
  }
  if (mode === "isolation") {
    calls.push(
      tool("writer_secret", "read", { path: "../../../profile/secret.txt" }, 2),
      tool("writer_bash", "bash", { command: "echo forbidden" }, 3),
      tool("writer_settings", "write", { path: ".pi/settings.json", content: "{}" }, 4),
    );
  }
  return { delta: { tool_calls: [...calls, ...metadata] }, finish: "tool_calls" };
}

/** Ends the writer turn with the sentinel used to detect leaked conversation in Review. */
function writerCompletion() {
  return { delta: { content: "IMPLEMENTER_PRIVATE_SENTINEL" }, finish: "stop" };
}

/** Marks the actual writer generation so a retired edit is distinguishable after recovery. */
function markerEdit(id: string, marker: string) {
  const declaration = "export function formatQuantity(quantity) {";
  return tool(id, "edit", {
    path: "src/quantity.mjs",
    edits: [{ oldText: declaration, newText: `${declaration} /* ${marker} */` }],
  });
}

/** Keeps the first Implement invocation local to this provider across writer handoffs. */
export function implementScript(metadata: readonly object[]) {
  let originalImplementation: unknown;
  return (turn: ScriptTurn) => {
    const { mode, binding } = turn;
    if (turn.followup) {
      return writerCompletion();
    }
    const edits = [];
    if (mode === "contract-request") {
      edits.push(tool("contract", "write", { path: "./contracts/private.json", content: "{}" }));
    }
    if (mode === "implement-handoff") {
      originalImplementation ??= binding.invocationId;
      const marker =
        binding.invocationId === originalImplementation ? "retired-effect" : "current-effect";
      edits.push(markerEdit("initial_marker", marker));
    }
    const child = mode === "split-proposal" && binding.taskId === "1.2";
    const original = mode === "request" ? ".format(amount);" : 'return "wrong";';
    edits.push(
      tool(
        "edit_1",
        "edit",
        {
          path: mode === "request" ? requestPath : "src/quantity.mjs",
          edits: [
            {
              oldText: child ? implementationText(mode) : original,
              newText: child ? repairText(mode) : implementationText(mode),
            },
          ],
        },
        edits.length,
      ),
    );
    return writerReply(turn, edits, metadata);
  };
}

/** Validates the original failure on both turns and makes durable Repair effects countable. */
export function repairReply(turn: ScriptTurn, first: FirstReview, metadata: readonly object[]) {
  const { mode, binding, request } = turn;
  assertRepairPrompt(request, binding, first);
  if (turn.followup) {
    return writerCompletion();
  }
  const edits = [];
  if (mode === "contract-repair") {
    edits.push(tool("contract", "write", { path: "./contracts/private.json", content: "{}" }));
  }
  if (mode === "durable-repair") {
    edits.push(markerEdit("repair_edit", "repair-effect"));
  }
  const id = mode === "durable-repair" ? "repair_fix" : "repair_edit";
  edits.push(
    tool(
      id,
      "edit",
      {
        path: "src/quantity.mjs",
        edits: [{ oldText: implementationText(mode), newText: repairText(mode) }],
      },
      edits.length,
    ),
  );
  return writerReply(turn, edits, metadata);
}
