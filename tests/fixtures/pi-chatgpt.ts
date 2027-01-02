import assert from "node:assert/strict";
import { Server } from "node:net";

const oauthPort = 1455;
// Let Pi own the callback lifetime without binding the operator's normal login port.
Server.prototype.listen = new Proxy(Server.prototype.listen, {
  apply(target, receiver, args: unknown[]) {
    assert.equal(args[0], oauthPort);
    assert.equal(args[1], "127.0.0.1");
    return Reflect.apply(target, receiver, [0, ...args.slice(1)]);
  },
});

/** Only synthetic token exchange and account discovery are allowed by the login fixture. */
export async function signInFixture(input: string | URL | Request, init?: RequestInit) {
  const request = input instanceof Request && !init ? input : new Request(input, init);
  assert.equal(request.redirect, "error");
  if (request.url === "https://auth.openai.com/api/accounts/oauth/token") {
    const body = new URLSearchParams(await request.text());
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(body.get("code"), "synthetic-code");
    return Response.json({
      access_token: "subscription-marker",
      refresh_token: "refresh-marker",
      id_token: "id-marker",
      scope: "chatgpt.tokens.use.direct",
      expires_in: 3600,
    });
  }
  assert.equal(request.url, "https://api.openai.com/v1/models");
  assert.equal(request.headers.get("authorization"), "Bearer subscription-marker");
  return Response.json({
    models: [{ slug: "gpt-6.2-sol", visibility: "list", display_name: "GPT-6.2 Sol" }],
  });
}
