import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { artifactDigest } from "../v2/bindings.js";
import {
  hostedChoice,
  hostedPi,
  hostedProfile,
  requireHostedModel,
} from "../v2/hosted-provider.js";
import { requireHostedAccess, resolvePiModel, routeDigest } from "../v2/pi-model.js";
import { start } from "../v2/start.js";
import { resolveStart } from "../v2/start-inputs.js";
import { sse, text, tool } from "./fixtures/pi-pilot-script.js";
import { change, fixture } from "./fixtures/pi-project.js";
import { messageText, object } from "./fixtures/pi-script-input.js";
import { createProject } from "./fixtures/project.js";

/** Uses a fresh home for this test process so setup cannot read any operator credentials. */
function testProfile(t: TestContext) {
  const home = createProject(t);
  for (const [name, value] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    XAI_API_KEY: "xai-forbidden",
    OPENAI_API_KEY: "sk-forbidden",
  })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = previous;
      }
    });
  }
  assert.equal(homedir(), home);
  const profile = hostedProfile();
  mkdirSync(profile, { recursive: true });
  return profile;
}

test("hosted routing uses the selected stored key, ignores project configuration and refuses a different endpoint", async (t) => {
  const profile = testProfile(t);
  const choice = hostedChoice("xai/grok-4.3");
  assert.ok(choice);
  assert.equal(hostedChoice("xai/unqualified"), undefined);
  const admission = { profile, model: "xai/grok-4.3" };
  const file = join(profile, "auth.json");
  writeFileSync(join(profile, "models.json"), "invalid project configuration");
  const offline = await hostedPi(profile, choice, false);
  assert.equal(offline.model.baseUrl, "https://api.x.ai/v1");
  assert.throws(() => requireHostedModel({ ...offline.model, baseUrl: "https://example.invalid" }));
  for (const key of [undefined, "!forbidden", "XAI_API_KEY", "sk-wrong-provider"]) {
    writeFileSync(file, JSON.stringify({ xai: { type: "api_key", key } }));
    await assert.rejects(requireHostedAccess(admission), /stored API key/u);
    await assert.rejects(hostedPi(profile, choice, true), /stored API key/u);
  }
  writeFileSync(file, JSON.stringify({ xai: { type: "api_key", key: "xai-synthetic" } }));
  await requireHostedAccess(admission);
  await assert.rejects(
    resolveStart({
      ...admission,
      project: process.cwd(),
      change: "example",
      requestKey: "test",
      specRoot: "openspec",
      revision: "HEAD",
    }),
    /billing confirmation/u,
  );
  const pi = await hostedPi(profile, choice, true);
  const auth = await pi.modelRuntime.getAuth(pi.model);
  assert.equal(auth?.auth.apiKey, "xai-synthetic");
  await assert.rejects(hostedPi(process.cwd(), choice, true), /stored API key/u);
});

test("hosted Plans use only the approved billing mode, isolate reads and debit the exact native requests", async (t) => {
  const profile = testProfile(t);
  const file = join(profile, "auth.json");
  writeFileSync(
    file,
    JSON.stringify({
      xai: { type: "api_key", key: "xai-synthetic" },
      openai: { type: "api_key", key: "sk-synthetic" },
    }),
  );
  const lifetimeMs = 60 * 60 * 1000;
  writeFileSync(
    join(profile, "chatgpt.json"),
    JSON.stringify({
      openai: {
        type: "oauth",
        clientId: "test",
        scopes: ["chatgpt.tokens.use.direct"],
        access: "subscription-synthetic",
        refresh: "refresh-synthetic",
        expires: Date.now() + lifetimeMs,
      },
    }),
  );
  const sends: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Request) => {
    assert.equal(input.method, "POST");
    assert.equal(input.redirect, "error");
    const payload = object(await input.json());
    assert.equal(payload.store, false);
    const xai = payload.model === "grok-4.3";
    assert.equal(
      input.url,
      xai ? "https://api.x.ai/v1/responses" : "https://api.openai.com/v1/responses",
    );
    const paid = xai ? "Bearer xai-synthetic" : "Bearer sk-synthetic";
    const apiKey = xai || payload.model === "gpt-5.4-mini";
    assert.equal(
      input.headers.get("authorization"),
      apiKey ? paid : "Bearer subscription-synthetic",
    );
    assert.ok(!JSON.stringify(payload).includes("synthetic"));
    assert.ok(Array.isArray(payload.input));
    const messages = payload.input.map(object);
    const tools = payload.model === "gpt-6.2-sol" ? messages.shift()?.tools : payload.tools;
    assert.ok(Array.isArray(tools));
    assert.deepEqual(
      tools.map((entry) => object(entry).name),
      ["read"],
    );
    const send = input.headers.get("x-agentic-sdlc-send-id");
    assert.ok(send);
    sends.push(send);
    const body = messageText(object(messages[1]));
    const request = object(JSON.parse(body.slice(body.indexOf("\n") + 1)));
    const result = messages.find((entry) => entry.type === "function_call_output");
    const task = object(request.task);
    if (result) {
      assert.match(JSON.stringify(result.output), /formatQuantity/u);
    }
    const stream = result
      ? text(
          JSON.stringify({
            binding: request.binding,
            scenarios: task.scenarios,
            writeScope: task.writeScope,
            checks: task.checks,
            steps: ["Render the quantity correctly."],
          }),
        )
      : sse([tool("read_1", "read", { path: "src/quantity.mjs" })]);
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  });
  for (const model of [
    "xai/grok-4.3",
    "openai/gpt-5.4-mini",
    "openai/gpt-6.2-sol",
    "openai/gpt-5.4",
  ]) {
    const { project, state, base } = fixture(t, "approve");
    const selected = await resolvePiModel(profile, model);
    const expectedModelDigest = routeDigest(selected);
    const paid = model === "openai/gpt-5.4-mini" || model === "xai/grok-4.3";
    assert.equal(expectedModelDigest === artifactDigest(selected), paid);
    if (!paid) {
      await assert.rejects(
        requireHostedAccess({ model, profile, modelDigest: artifactDigest(selected) }),
      );
    }
    const result = await start({
      profile,
      model,
      project,
      change,
      stateDir: state,
      revision: base,
      specRoot: "openspec",
      expectedModelDigest,
      workflow: "plan",
      maximumSubmissions: 2,
      requestKey: model,
    });
    assert.equal(result.status, "planned");
    assert.ok("budget" in result);
    assert.deepEqual(
      result.budget.reservations.map((entry) => entry.sendId),
      sends.slice(-2),
    );
    assert.equal(result.budget.observedUsage.totalTokens, 50);
    assert.equal(result.budget.remaining, 0);
    assert.ok(!JSON.stringify(result).includes("-synthetic"));
  }
  assert.equal(new Set(sends).size, 8);
});
