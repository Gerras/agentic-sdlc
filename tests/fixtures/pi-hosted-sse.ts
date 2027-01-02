import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { sse, text, tool } from "./pi-pilot-script.js";
import { messageText, object, promptRole } from "./pi-script-input.js";

/** Intercepts the SDK at the network boundary and responds only to the selected physical model. */
export async function hostedSse(input: string | URL | Request, init?: RequestInit) {
  const post = input instanceof Request && !init ? input : new Request(input, init);
  const payload = object(await post.json());
  const xai = payload.model === "grok-4.3";
  assert.equal(
    post.url,
    xai ? "https://api.x.ai/v1/responses" : "https://api.openai.com/v1/responses",
  );
  const marker = process.env.PI_TEST_PLAN_MARKER;
  if (marker) {
    appendFileSync(marker, "post\n");
    assert.equal(payload.model, "gpt-6.2-sol");
    assert.equal(post.headers.get("authorization"), "Bearer subscription-marker");
  } else {
    assert.equal(
      post.headers.get("authorization"),
      xai ? "Bearer xai-private-marker" : "Bearer sk-private-marker",
    );
  }
  assert.equal(post.redirect, "error");
  assert.ok(post.headers.has("x-agentic-sdlc-send-id"));
  assert.equal(payload.store, false);
  assert.doesNotMatch(JSON.stringify(payload), /private-marker/u);
  assert.ok(Array.isArray(payload.input));
  const messages = payload.input.map(object);
  const tools = marker ? messages.shift()?.tools : payload.tools;
  const prompt = messageText(object(messages[1]));
  const role = promptRole(prompt);
  const request = object(JSON.parse(prompt.slice(prompt.indexOf("\n") + 1)));
  const result = messages.find((entry) => entry.type === "function_call_output");
  const { binding } = request;
  const draftPath = "app/src/amount.ts";
  const draftDelivery = prompt.includes(draftPath);
  const path = draftDelivery ? draftPath : "src/quantity.mjs";
  let reply: string;
  if (prompt.startsWith("{")) {
    assert.ok(Array.isArray(tools));
    assert.deepEqual(tools.map((item) => object(item).name).sort(), ["find", "read"]);
    const file = draftPath;
    if (!result) {
      reply = sse([tool("discover", "read", { path: file })]);
    } else {
      assert.match(JSON.stringify(result.output), /formatAmount/u);
      assert.ok(Array.isArray(request.previous));
      const revised = request.previous.length > 0;
      if (revised) {
        assert.match(JSON.stringify(request.previous), /also cover missing amounts/u);
      }
      reply = text(
        JSON.stringify({
          kind: "draft",
          change: "fix-display",
          files: [file],
          evidence: [file],
          summary: revised
            ? "Normalize signed zero and cover missing amounts."
            : "Normalize signed zero.",
          expected: "$0.00",
          assumptions: "Display only.",
          risk: "Small display change.",
          steps: ["Check the rounded value."],
          when: "Displaying a tiny negative amount",
          regression: "Keep genuine negatives and missing values.",
          ...(String(request.request).includes("Canadian cents") && {
            probe: {
              file,
              exportName: "formatAmount",
              cases: [
                { args: [{ negativeZero: true }], expected: "$0.00" },
                { args: [0], expected: "$0.00" },
                { args: [-101], expected: "-$1.01" },
                { args: [null], expected: "—" },
                { args: [], expected: "—" },
              ],
            },
          }),
        }),
      );
    }
  } else if (role === "implement") {
    const edit = draftDelivery
      ? { oldText: "format(value/100)", newText: "format(value === 0 ? 0 : value/100)" }
      : { oldText: 'return "wrong";', newText: "return String(quantity);" };
    reply = result ? text("complete") : sse([tool("edit", "edit", { path, edits: [edit] })]);
  } else if (!result) {
    reply = sse([tool("read", "read", { path })]);
  } else if (role === "plan") {
    const task = object(request.task);
    reply = text(
      JSON.stringify({
        binding,
        scenarios: task.scenarios,
        writeScope: task.writeScope,
        checks: task.checks,
        steps: request.approvedSteps ?? ["Show the stored quantity."],
      }),
    );
  } else {
    assert.equal(role, "review");
    assert.ok(
      Array.isArray(request.checks) &&
        request.checks.length > 0 &&
        request.checks.every((check) => object(check).passed),
    );
    assert.match(
      JSON.stringify(result.output),
      draftDelivery ? /value === 0/u : /String\(quantity\)/u,
    );
    reply = text(JSON.stringify({ binding, decision: "approved" }));
  }
  return new Response(reply, { headers: { "content-type": "text/event-stream" } });
}
