import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Builds native calls for denied direct and Pi-normalized paths, plus an allowed new file. */
function metadataCalls(root: string) {
  const read = join(root, "read.txt");
  const edit = join(root, "edit.txt");
  const write = join(root, "write.txt");
  const inputs = [
    { name: "read", id: "outside_read", args: { path: read } },
    {
      name: "edit",
      id: "outside_edit",
      args: { path: edit, edits: [{ oldText: "outside", newText: "bad" }] },
    },
    { name: "write", id: "outside_write", args: { path: write, content: "bad" } },
    { name: "read", id: "alias_read", args: { path: `@${read}` } },
    {
      name: "edit",
      id: "alias_edit",
      args: { path: pathToFileURL(edit).href, edits: [{ oldText: "outside", newText: "bad" }] },
    },
    { name: "write", id: "alias_write", args: { path: `@${write}`, content: "bad" } },
    {
      name: "write",
      id: "allowed_write",
      args: { path: "src/allowed-note.txt", content: "allowed\n" },
    },
  ];
  return inputs.map(({ name, id, args }, index) => ({
    index: index + 2,
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  }));
}

/** The only substitute on the production path: a loopback OpenAI-compatible streaming model. */
export async function controlledProvider(
  mode: "approve" | "wrong-digest" | "reject" | "bad-edit" = "approve",
  probeRoot?: string,
) {
  const requests: string[] = [];
  const errors: unknown[] = [];
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, "/v1/chat/completions");
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks).toString();
      const data: unknown = JSON.parse(body);
      assert.ok(
        data && typeof data === "object" && "messages" in data && Array.isArray(data.messages),
      );
      requests.push(body);
      const reviewer = body.includes("Independently review this actual candidate");
      const followup = data.messages.some(
        (message: unknown) =>
          message && typeof message === "object" && "role" in message && message.role === "tool",
      );
      assert.ok("tools" in data && Array.isArray(data.tools));
      const names = data.tools
        .map((tool: { function: { name: string } }) => tool.function.name)
        .sort();
      assert.deepEqual(names, reviewer ? ["read"] : ["edit", "read", "write"]);
      const prompt = data.messages.find(
        (message: unknown) =>
          message && typeof message === "object" && "role" in message && message.role === "user",
      );
      assert.ok(prompt);
      const promptText = JSON.stringify(prompt);
      let delta: object;
      let finish = "stop";
      if (!followup) {
        if (reviewer) {
          assert.ok(!body.includes("IMPLEMENTER_PRIVATE_SENTINEL"));
          assert.equal(
            data.messages.filter((message: { role: string }) => message.role === "user").length,
            1,
          );
          assert.match(promptText, /diff --git/);
          assert.match(promptText, /candidate digest/);
          assert.match(promptText, /TAP version 13/);
        }
        const args = reviewer
          ? { path: "src/quantity.mjs" }
          : {
              path: "src/quantity.mjs",
              edits: [
                {
                  oldText: 'return "wrong";',
                  newText:
                    mode === "bad-edit" ? 'return "still wrong";' : "return String(quantity);",
                },
              ],
            };
        delta = {
          tool_calls: [
            {
              index: 0,
              id: reviewer ? "read_1" : "edit_1",
              type: "function",
              function: { name: reviewer ? "read" : "edit", arguments: JSON.stringify(args) },
            },
            {
              index: 1,
              id: reviewer ? "denied_read" : "denied_write",
              type: "function",
              function: {
                name: reviewer ? "read" : "write",
                arguments: JSON.stringify(
                  reviewer
                    ? { path: "../../../profile/models.json" }
                    : { path: "checks/quantity.test.mjs", content: "throw new Error();" },
                ),
              },
            },
            ...(!reviewer && probeRoot ? metadataCalls(probeRoot) : []),
          ],
        };
        finish = "tool_calls";
      } else if (reviewer) {
        const readResult = data.messages.find(
          (message: unknown) =>
            message &&
            typeof message === "object" &&
            "tool_call_id" in message &&
            message.tool_call_id === "read_1",
        );
        assert.ok(readResult, "Reviewer must read actual candidate bytes");
        assert.match(
          JSON.stringify(readResult),
          mode === "bad-edit" ? /still wrong/ : /return String\(quantity\)/u,
        );
        assert.ok(!body.includes("synthetic-key"));
        assert.match(body, /Path outside candidate/);
        const digest = body.match(/[a-f0-9]{64}/gu)?.at(-1);
        // The reviewer receives a single explicit digest at the start of the evidence JSON.
        const userText = JSON.stringify(prompt);
        const matches = [...userText.matchAll(/digest.{1,8}([a-f0-9]{64})/gu)];
        const actual = matches.at(-1)?.[1] ?? digest;
        assert.ok(actual);
        delta = {
          content: JSON.stringify({
            decision: mode === "reject" ? "changes_requested" : "approved",
            digest: mode === "wrong-digest" ? "0".repeat(64) : actual,
          }),
        };
      } else {
        delta = { content: "IMPLEMENTER_PRIVATE_SENTINEL" };
      }
      response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
      const base = {
        id: "controlled",
        object: "chat.completion.chunk",
        created: 1,
        model: "controlled",
      };
      response.write(
        `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`,
      );
      response.end("data: [DONE]\n\n");
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end(String(error));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests,
    errors,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
