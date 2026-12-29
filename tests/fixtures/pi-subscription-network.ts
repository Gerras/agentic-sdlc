import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

// Transparent test-only routing of the native SDK's two fixed HTTPS requests to a
// counted loopback endpoint. No real provider or credential can be used by this preload.
const endpoint = process.env.PI_TEST_SUBSCRIPTION_ENDPOINT;
if (endpoint && /[\\/]dist[\\/]v2[\\/]cli\.js$/u.test(process.argv[1] ?? "")) {
  const control = process.env.PI_TEST_SUBSCRIPTION_CONTROL_DIR;
  assert.ok(control);
  if (existsSync(join(control, "missing-model"))) {
    const getPhysicalModel = ModelRuntime.prototype.getPhysicalModel;
    ModelRuntime.prototype.getPhysicalModel = function (provider, model) {
      if (provider === "openai-codex" && model === "gpt-6.2-sol") {
        return undefined;
      }
      return getPhysicalModel.call(this, provider, model);
    };
  }
  if (existsSync(join(control, "changed-route"))) {
    const { subscriptionRoute } = await import(
      new URL("../../../dist/v2/subscription-policy.js", import.meta.url).href
    );
    Object.assign(subscriptionRoute, { effort: "low" });
  }
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    // Preserve the production request's signal through the loopback fetch. An intermediate
    // Request can lose its abort link when Node collects it while the answer is still held.
    const request =
      input instanceof Request && init === undefined ? input : new Request(input, init);
    const url = new URL(request.url);
    if (
      url.href !== "https://chatgpt.com/backend-api/codex/responses" &&
      url.href !== "https://auth.openai.com/oauth/token"
    ) {
      throw new Error("Unexpected network request in subscription qualification");
    }
    assert.equal(request.redirect, "error");
    return original(new URL(url.pathname, endpoint), {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: request.signal,
      redirect: request.redirect,
      ...{ duplex: "half" as const },
    });
  };
}
