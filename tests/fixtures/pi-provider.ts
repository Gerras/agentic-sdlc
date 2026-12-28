import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { deliveryScript, type ProviderMode } from "./pi-script.js";
import type { FeatureFault } from "./pi-script-review.js";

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

/** Optional HTTP response from the controlled endpoint before its normal scripted model reply. */
export type ProviderDirective = { status: number; headers?: Record<string, string> };

/** An optional action at the controlled endpoint receipt boundary. */
export type ProviderHook = (
  body: string,
) => Promise<void> | Promise<ProviderDirective | undefined> | void | ProviderDirective;

/** The only substitute on the production path: a loopback OpenAI-compatible streaming model. */
export async function controlledProvider(
  mode: ProviderMode = "approve",
  probeRoot?: string,
  beforeReply?: ProviderHook,
  findingObservation?: string,
  featureFault?: FeatureFault,
) {
  const requests: string[] = [];
  const arrivals: { method: string | undefined; url: string | undefined; bytes: number }[] = [];
  const sendIds: (string | undefined)[] = [];
  const errors: unknown[] = [];
  const reply = deliveryScript(
    mode,
    probeRoot ? metadataCalls(probeRoot) : [],
    findingObservation,
    featureFault,
  );
  const server = createServer(async (request, response) => {
    const arrival = { method: request.method, url: request.url, bytes: 0 };
    arrivals.push(arrival);
    const identity = request.headers["x-agentic-sdlc-send-id"];
    sendIds.push(typeof identity === "string" ? identity : undefined);
    try {
      assert.equal(request.url, "/v1/chat/completions");
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk);
        arrival.bytes += bytes.length;
        chunks.push(bytes);
      }
      const body = Buffer.concat(chunks).toString();
      const data: unknown = JSON.parse(body);
      assert.ok(
        data && typeof data === "object" && "messages" in data && Array.isArray(data.messages),
      );
      requests.push(body);
      const directive = await beforeReply?.(body);
      if (directive) {
        response
          .writeHead(directive.status, directive.headers ?? {})
          .end(JSON.stringify({ error: { message: "controlled HTTP failure" } }));
        return;
      }
      const { delta, finish } = reply(data);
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
    arrivals,
    sendIds,
    errors,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
