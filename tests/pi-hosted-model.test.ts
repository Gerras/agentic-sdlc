import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  hostedChoice,
  hostedPi,
  hostedProfile,
  requireHostedModel,
} from "../v2/hosted-provider.js";
import { requireHostedAccess } from "../v2/pi-model.js";
import { resolveStart } from "../v2/start-inputs.js";
import { createProject } from "./fixtures/project.js";

test("hosted routing uses the selected stored key, ignores project configuration and refuses a different endpoint", async (t) => {
  const home = createProject(t);
  for (const [name, value] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    XAI_API_KEY: "xai-forbidden",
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
    assert.throws(() => requireHostedAccess(admission), /stored API key/u);
    await assert.rejects(hostedPi(profile, choice, true), /stored API key/u);
  }
  writeFileSync(file, JSON.stringify({ xai: { type: "api_key", key: "xai-synthetic" } }));
  requireHostedAccess(admission);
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
  await assert.rejects(hostedPi(home, choice, true), /stored API key/u);
});
