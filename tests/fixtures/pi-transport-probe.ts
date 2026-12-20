import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openRunStorage } from "../../v2/durable-storage.js";
import { Budget } from "../../v2/inference-budget.js";
import { initializePi, openRole, Role } from "../../v2/roles.js";

/** Real native role and minimal endpoint for transport behavior probes independent of workflow scripts. */
export async function transportProbe(
  context: TestContext,
  options: { firstStatus?: 429 | 307; usage?: boolean; afterFirstChunk?: () => Promise<void> } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "pi-transport-probe-"));
  const profile = join(directory, "profile");
  mkdirSync(profile);
  const posts: { url: string; identity: string | undefined }[] = [];
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      // Consume the real native HTTP request before reporting receipt.
    }
    assert.equal(request.method, "POST");
    const identity = request.headers["x-agentic-sdlc-send-id"];
    posts.push({
      url: request.url ?? "",
      identity: typeof identity === "string" ? identity : undefined,
    });
    if (posts.length === 1 && options.firstStatus === 429) {
      response
        .writeHead(429, { "Retry-After": "0" })
        .end(JSON.stringify({ error: { message: "retry" } }));
      return;
    }
    if (posts.length === 1 && options.firstStatus === 307) {
      response.writeHead(307, { Location: "/v1/redirected" }).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const base = { id: "probe", object: "chat.completion.chunk", created: 1, model: "controlled" };
    const choices = [
      { index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null },
      { index: 0, delta: {}, finish_reason: "stop" },
    ];
    for (const [index, choice] of choices.entries()) {
      response.write(
        `data: ${JSON.stringify({ ...base, choices: [choice], ...(options.usage === false ? {} : { usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } }) })}\n\n`,
      );
      if (index === 0) {
        await options.afterFirstChunk?.();
      }
    }
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}/v1`;
  writeFileSync(
    join(profile, "models.json"),
    JSON.stringify({
      providers: {
        qualification: {
          baseUrl: endpoint,
          api: "openai-completions",
          apiKey: "synthetic-key",
          models: [{ id: "controlled", name: "Controlled", contextWindow: 8192, maxTokens: 1024 }],
        },
      },
    }),
  );
  context.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  /** Starts a fresh actual SDK role with the pinned qualification settings. */
  async function session() {
    const role = await openRole(
      await initializePi(profile, "qualification/controlled"),
      directory,
      Role.Planner,
      [],
      [],
    );
    context.after(() => role.dispose());
    return role;
  }
  return { directory, endpoint, posts, session };
}

/** Creates a real native conversation budget with its original transaction line. */
export async function nativeBudget(context: TestContext, maximum: number) {
  const directory = mkdtempSync(join(tmpdir(), "pi-native-budget-"));
  const storage = await openRunStorage(join(directory, "budget.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  context.after(async () => {
    await harness.close(ctx);
    rmSync(directory, { recursive: true, force: true });
  });
  const root = await harness.root(ctx);
  await root.commit(async (tx) => {
    (await tx.doc(Budget, root.id)).maximumSubmissions = maximum;
  }, ctx);
  return { harness, root };
}
