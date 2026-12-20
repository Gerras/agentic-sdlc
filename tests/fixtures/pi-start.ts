import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";

import { change, fixture } from "./pi-project.js";
import { controlledProvider } from "./pi-provider.js";
import { alternateIndex, metadataProbe } from "./pi-regressions.js";
import type { ProviderMode } from "./pi-script.js";

const exec = promisify(execFile);
/** Runs the built production package command against an actual OpenAI-compatible endpoint. */
export async function launch(
  context: TestContext,
  mode: ProviderMode,
  disabled: boolean,
  unavailable: "sdk" | "model" | false = false,
  variation?: "alternate-index" | "latin1" | "metadata" | "missing-profile",
) {
  const target = fixture(context, mode, variation);
  const index = variation === "alternate-index" ? alternateIndex(target.project) : undefined;
  const probe = variation === "metadata" ? metadataProbe(target.project) : undefined;
  const provider = await controlledProvider(mode, probe?.root);
  context.after(provider.close);
  writeFileSync(
    join(target.profile, "models.json"),
    JSON.stringify({
      providers: {
        qualification: {
          baseUrl: provider.url,
          api: "openai-completions",
          apiKey: "synthetic-key",
          models: [{ id: "controlled", name: "Controlled", contextWindow: 8192, maxTokens: 1024 }],
        },
      },
    }),
  );
  const env = {
    ...process.env,
    AGENTIC_SDLC_PI_PROFILE: target.profile,
    AGENTIC_SDLC_PI_MODEL:
      unavailable === "model" ? "qualification/missing" : "qualification/controlled",
    ...(index ? { GIT_INDEX_FILE: index.indexPath } : {}),
    ...probe?.env,
    NODE_OPTIONS: [
      ...(disabled ? [`--import=${new URL("./pi-disable.js", import.meta.url).href}`] : []),
      ...(probe ? [`--import=${probe.preload}`] : []),
    ].join(" "),
    ...(unavailable === "sdk" ? { PI_QUALIFICATION_UNAVAILABLE: "1" } : {}),
  };
  const result = await exec(
    process.execPath,
    [
      "--run",
      "start",
      "--",
      "--project",
      target.project,
      "--change",
      change,
      "--state-dir",
      target.state,
      "--revision",
      target.base,
    ],
    {
      cwd: process.cwd(),
      env,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  ).catch((error: unknown) => {
    assert.ok(
      error &&
        typeof error === "object" &&
        "stdout" in error &&
        "stderr" in error &&
        "code" in error,
    );
    return { stdout: String(error.stdout), stderr: String(error.stderr), code: error.code };
  });
  assert.deepEqual(provider.errors, []);
  assert.deepEqual(readFileSync(join(target.project, "src/quantity.mjs")), target.sourceBytes);
  return { target, provider, result, index, probe };
}
