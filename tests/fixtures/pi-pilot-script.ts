import assert from "node:assert/strict";
import { assertFailedPilotRepair, object, promptRole } from "./pi-script-input.js";

const example =
  "node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state";
export const syntheticBaseline = [
  "agentic-sdlc --project <repo> --change <approved-change> [--spec-root openspec] [--revision HEAD] [--state-dir <dir>] [--request-key <key>] [--await-repair-approval] [--max-submissions <count>] [--close-on-input]",
  "agentic-sdlc --resume <run UUID> --state-dir <dir> [--decision <token>] [--close-on-input]",
  "agentic-sdlc --qualify-subscription --state-dir <dir> [--resume <run UUID>] [--close-on-input]",
  "agentic-sdlc --history --state-dir <dir> --change <change> [--project <repo>] [--spec-root openspec]",
  "Resume example:",
  example,
];
const syntheticGuidance = [
  `${example} --decision "<pending-token>"`,
  "Synthetic fixture: waiting for pending.kind approve-repair.",
  "Inspect the review finding and patch before using pending.token from the same run's private report.json.",
  "Replace UUID, directory and token. Keep the token private.",
  "Use --subscription-delivery only if the original run used it.",
  "One repair attempt is allowed. Patch integration belongs to the developer.",
];
const scenario = "cli-help#Repair%20approval%20guidance/Approve%20one%20pending%20repair";
export const syntheticSlot = "// synthetic pilot fixture slot";
export const syntheticFinding = "// synthetic independent review finding";
const syntheticWait = syntheticGuidance[1];

/** Creates native Codex Responses SSE output from synthetic text or tool calls. */
export function sse(items: Record<string, unknown>[]) {
  const events: object[] = [
    { type: "response.created", response: { id: "resp_fixture", status: "in_progress" } },
  ];
  for (const [index, item] of items.entries()) {
    if (item.type === "function_call") {
      events.push(
        {
          type: "response.output_item.added",
          output_index: index,
          item: { ...item, arguments: "" },
        },
        {
          type: "response.function_call_arguments.delta",
          output_index: index,
          delta: item.arguments,
        },
      );
    } else {
      events.push(
        { type: "response.output_item.added", output_index: index, item: { ...item, content: [] } },
        {
          type: "response.content_part.added",
          output_index: index,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
        },
        {
          type: "response.output_text.delta",
          output_index: index,
          content_index: 0,
          delta: object((item.content as unknown[])[0]).text,
        },
      );
    }
    events.push({ type: "response.output_item.done", output_index: index, item });
  }
  events.push({
    type: "response.completed",
    response: {
      id: "resp_fixture",
      status: "completed",
      output: items,
      usage: {
        input_tokens: 20,
        output_tokens: 5,
        total_tokens: 25,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 1 },
      },
    },
  });
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

/** Returns the SDK-native wire tool call format used by Codex SSE. */
export function tool(id: string, name: string, args: object) {
  return {
    type: "function_call",
    id: `fc_${id}`,
    call_id: id,
    name,
    arguments: JSON.stringify(args),
    status: "completed",
  };
}

/** Returns native assistant text without bypassing the actual Pi session. */
export function text(content: string) {
  return sse([
    {
      id: "msg_fixture",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: content, annotations: [] }],
    },
  ]);
}

/** Extracts the actual native user request and validates expected fresh role/tool context. */
export function pilotScript(repair: boolean | "check", payloads: Record<string, unknown>[]) {
  let firstReview = true;
  return (payload: Record<string, unknown>) => {
    assert.equal(payload.model, "gpt-6.2-sol");
    assert.equal(object(payload.reasoning).effort, "medium");
    assert.equal(payload.store, false);
    assert.ok(Array.isArray(payload.input));
    const input = payload.input.map(object);
    const declaration = input[0];
    const system = input[1];
    const user = input[2];
    assert.ok(declaration && system && user);
    assert.equal(declaration.type, "additional_tools");
    assert.equal(system.role, "developer");
    assert.equal(user.role, "user");
    assert.ok(Array.isArray(user.content));
    const prompt = String(object(user.content[0]).text);
    const newline = prompt.indexOf("\n");
    assert.ok(newline > 0);
    const request = object(JSON.parse(prompt.slice(newline + 1)));
    const binding = object(request.binding);
    const role = promptRole(prompt);
    assert.match(String(system.content), /Use only the approved relative file/u);
    assert.ok(Array.isArray(declaration.tools));
    assert.deepEqual(
      declaration.tools.map((item) => object(item).name).sort(),
      role === "plan" || role === "review" ? ["read"] : ["edit", "read", "write"],
    );
    payloads.push(payload);
    const results = input.filter((item) => item.type === "function_call_output");
    const output = (id: string) => results.find((item) => item.call_id === id)?.output;
    if (results.length === 0) {
      if (role === "review") {
        const candidate = object(request.candidate);
        assert.equal(binding.candidateDigest, candidate.digest);
        assert.match(String(candidate.diff), /synthetic/u);
        assert.ok(Array.isArray(request.checks));
        const receipt = object(request.checks[0]);
        assert.equal(receipt.digest, candidate.digest);
        assert.equal(receipt.passed, true);
        assert.equal(receipt.launch, undefined);
        assert.ok(Array.isArray(receipt.observations));
        assert.equal(typeof receipt.receiptDigest, "string");
      }
      if (role === "repair" && repair === "check") {
        assertFailedPilotRepair(request, binding);
      } else if (role === "repair") {
        const candidate = object(request.reviewedCandidate);
        assert.equal(binding.parentDigest, candidate.digest);
        assert.equal(object(object(request.review).finding).scenarioId, scenario);
        assert.ok(Array.isArray(request.checks));
        assert.equal(object(request.checks[0]).digest, candidate.digest);
        assert.equal(object(request.checks[0]).launch, undefined);
      }
      return sse([
        tool("read_1", "read", { path: "v2/cli.ts" }),
        tool("denied_read", "read", { path: "v2/unknown.ts" }),
      ]);
    }
    assert.ok(JSON.stringify(output("read_1")).includes("synthetic"));
    assert.match(JSON.stringify(output("denied_read")), /denied/u);
    if (role === "plan") {
      const task = object(request.task);
      return text(
        JSON.stringify({
          binding,
          scenarios: task.scenarios,
          writeScope: task.writeScope,
          checks: task.checks,
          steps: ["Adjust the synthetic fixture slot to satisfy the mapped example."],
        }),
      );
    }
    if (role === "review") {
      if (repair === true && firstReview) {
        firstReview = false;
        return text(
          JSON.stringify({
            binding,
            decision: "changes_requested",
            finding: {
              scenarioId: scenario,
              candidateDigest: binding.candidateDigest,
              observation: "Remove the synthetic review marker.",
            },
          }),
        );
      }
      return text(JSON.stringify({ binding, decision: "approved" }));
    }
    if (!output("edit_1")) {
      const oldText = role === "repair" ? syntheticFinding : syntheticSlot;
      const newText =
        role === "repair"
          ? repairOutput(repair)
          : [
              ...syntheticGuidance.map(
                (line) =>
                  `console.log(${JSON.stringify(repair === "check" && line === syntheticWait ? line.replace("waiting for ", "") : line)});`,
              ),
              repair ? syntheticFinding : "// synthetic fixture complete",
            ].join("\n");
      return sse([
        tool("edit_fail", "edit", {
          path: "v2/cli.ts",
          edits: [{ oldText: "missing synthetic match", newText: "denied" }],
        }),
        tool("edit_1", "edit", { path: "v2/cli.ts", edits: [{ oldText, newText }] }),
        tool("denied_write", "write", {
          path: "openspec/changes/add-repair-approval-help/repair-approval-help.test.mjs",
          content: "synthetic forbidden",
        }),
      ]);
    }
    assert.match(JSON.stringify(output("edit_fail")), /operation denied or failed/u);
    assert.match(JSON.stringify(output("edit_1")), /mutation succeeded/u);
    assert.match(JSON.stringify(output("denied_write")), /denied/u);
    return text("Synthetic implementation finished.");
  };
}

/** Restores the deliberately omitted wait instruction only in the check-triggered fixture. */
function repairOutput(repair: boolean | "check") {
  return repair === "check"
    ? `console.log(${JSON.stringify(syntheticWait)});\n// synthetic repair complete`
    : "// synthetic repair complete";
}
