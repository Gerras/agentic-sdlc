import assert from "node:assert/strict";
import { test } from "node:test";
import { availablePlanModels, planAccess, requirePlanBearer } from "../v2/chatgpt.js";
import { createProject, writeFixture } from "./fixtures/project.js";

const lifetimeMs = 60 * 60 * 1000;
const credential = {
  type: "oauth",
  clientId: "fixture",
  scopes: ["chatgpt.tokens.use.direct"],
  access: "synthetic-plan-access",
  refresh: "synthetic-refresh",
  expires: Date.now() + lifetimeMs,
};

test("ChatGPT plan access ignores a paid key and requires a listed account model", async (t) => {
  const dir = createProject(t);
  const save = (value: unknown) =>
    writeFixture(dir, { "chatgpt.json": JSON.stringify({ openai: value }) });
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-ambient";
  t.after(() => {
    if (previous === undefined) {
      delete process.env.OPENAI_API_KEY;
    } else {
      process.env.OPENAI_API_KEY = previous;
    }
  });
  writeFixture(dir, {
    "auth.json": JSON.stringify({ openai: { type: "api_key", key: "sk-profile" } }),
  });
  const outbound = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    assert.equal(request.method, "GET");
    assert.equal(request.url, "https://api.openai.com/v1/models");
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.get("authorization"), "Bearer synthetic-plan-access");
    return Response.json({
      models: [
        { slug: "gpt-6.2-sol", visibility: "hidden", display_name: "Hidden" },
        { slug: "gpt-5.4-mini", visibility: "list", display_name: "Unqualified" },
        { slug: "gpt-5.4", visibility: "list", display_name: "Visible" },
      ],
    });
  });
  for (const value of [
    undefined,
    { type: "api_key", key: "sk-other" },
    { ...credential, scopes: [] },
    { ...credential, access: "sk-wrong" },
  ]) {
    save(value);
    await assert.rejects(availablePlanModels(dir), /Check ChatGPT plan access/u);
  }
  assert.equal(outbound.mock.callCount(), 0);
  save(credential);
  assert.deepEqual([...(await availablePlanModels(dir))], [["gpt-5.4", "Visible"]]);
  assert.throws(() => requirePlanBearer(dir, "Bearer sk-ambient"), /Check ChatGPT/u);
  assert.equal(outbound.mock.callCount(), 1);
});

test("expired plan login can refresh only through the public token endpoint and never redirect", async (t) => {
  const dir = createProject(t);
  const expire = () =>
    writeFixture(dir, {
      "chatgpt.json": JSON.stringify({ openai: { ...credential, expires: 1 } }),
    });
  let redirect = true;
  const outbound = t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://auth.openai.com/api/accounts/oauth/token");
    assert.equal(request.redirect, "error");
    if (redirect) {
      return new Response("private-failure", {
        status: 307,
        headers: { location: "https://elsewhere.invalid/" },
      });
    }
    return Response.json({
      access_token: "synthetic-renewal",
      refresh_token: "synthetic-refresh",
      expires_in: 3600,
      scope: "chatgpt.tokens.use.direct",
    });
  });
  expire();
  await assert.rejects(planAccess(dir), {
    message: /^Check ChatGPT plan access.*No API key fallback\.$/u,
  });
  assert.equal(outbound.mock.callCount(), 1);
  redirect = false;
  expire();
  const active = await planAccess(dir);
  assert.equal(active.authorization, "Bearer synthetic-renewal");
  assert.equal(outbound.mock.callCount(), 2);
});
