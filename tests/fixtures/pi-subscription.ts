import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { zstdDecompressSync } from "node:zlib";
import type { qualifySubscription } from "../../v2/subscription-host.js";
import { cliLauncher } from "./pi-cli-launch.js";
import { completion } from "./pi-subscription-events.js";

export const syntheticToken = `synthetic.${Buffer.from(
  JSON.stringify({
    "https://api.openai.com/auth": { chatgpt_account_id: "synthetic-account" },
  }),
).toString("base64url")}.synthetic`;

/** Controlled endpoint scenarios use Pi's real OAuth and Codex SSE implementations. */
export type SubscriptionMode =
  | "success"
  | "missing-usage"
  | "unfinished-terminal"
  | "429"
  | "421"
  | "307"
  | "404"
  | "refresh-failed"
  | "refresh-redirect"
  | "hold";

/** CLI projection read from the actual subprocess. */
export type ProbeReport = Awaited<ReturnType<typeof qualifySubscription>>;

/** Narrows the production CLI's serialized report consumed by scenario assertions. */
export function probeReport(stdout: string): ProbeReport {
  const result: unknown = JSON.parse(stdout);
  assert.ok(result && typeof result === "object" && "runId" in result && "budget" in result);
  return result as ProbeReport;
}

/** Runs fresh production CLI processes with only synthetic auth and a counted endpoint. */
export async function subscriptionFixture(
  context: TestContext,
  mode: SubscriptionMode = "success",
) {
  const root = mkdtempSync(join(tmpdir(), "pi-subscription-test-"));
  context.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const profile = join(root, "agentic-sdlc", "pi-subscription");
  const state = join(root, "state");
  mkdirSync(profile, { recursive: true });
  const auth = join(profile, "auth.json");
  /** Configures only a synthetic credential, optionally stale to exercise native refresh. */
  function credentials(kind: "oauth" | "expired" | "api_key" | "absent") {
    const value =
      kind === "absent"
        ? {}
        : {
            "openai-codex":
              kind === "api_key"
                ? { type: "api_key", key: "synthetic-api-key" }
                : {
                    type: "oauth",
                    access: syntheticToken,
                    refresh: "synthetic-refresh",
                    expires: kind === "expired" ? Date.now() - 1000 : Date.now() + 3600000,
                  },
          };
    writeFileSync(auth, JSON.stringify(value));
  }
  credentials("oauth");
  // A conflicting profile is deliberately ignored; the builtin catalog is authoritative.
  writeFileSync(
    join(profile, "models.json"),
    JSON.stringify({
      providers: {
        "openai-codex": { baseUrl: "https://example.invalid/v1", apiKey: "!untrusted-command" },
      },
    }),
  );
  const requests: {
    path: string;
    method: string | undefined;
    sendId: string | undefined;
    bytes: number;
  }[] = [];
  const errors: unknown[] = [];
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const server = createServer(async (request, response) => {
    const path = request.url ?? "";
    const id = request.headers["x-agentic-sdlc-send-id"];
    const entry = {
      path,
      method: request.method,
      sendId: typeof id === "string" ? id : undefined,
      bytes: 0,
    };
    requests.push(entry);
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk);
        entry.bytes += bytes.length;
        chunks.push(bytes);
      }
      const bytes = Buffer.concat(chunks);
      assert.equal(request.method, "POST");
      if (path === "/oauth/token") {
        assert.ok(bytes.toString().includes("synthetic-refresh"));
        if (mode === "refresh-redirect") {
          response.writeHead(307, { Location: "/unexpected" }).end();
          return;
        }
        response.writeHead(401).end(JSON.stringify({ error: "synthetic refresh refused" }));
        return;
      }
      assert.equal(path, "/backend-api/codex/responses");
      assert.equal(request.headers.authorization, `Bearer ${syntheticToken}`);
      assert.equal(request.headers["chatgpt-account-id"], "synthetic-account");
      assert.ok(entry.sendId);
      assert.equal(request.headers["content-encoding"], "zstd");
      const decoded = zstdDecompressSync(bytes).toString();
      const payload = JSON.parse(decoded);
      assert.equal(payload.model, "gpt-6.2-sol");
      assert.equal(payload.reasoning.effort, "medium");
      assert.equal(payload.tools, undefined);
      assert.equal(payload.store, false);
      assert.equal(payload.stream, true);
      assert.deepEqual(payload.input, [
        {
          role: "developer",
          content: "You are performing a connectivity qualification. Reply briefly.",
        },
        { role: "user", content: [{ type: "input_text", text: "Reply with the word READY." }] },
      ]);
      assert.ok(
        !decoded.includes(root) && !decoded.includes("<cwd>") && !decoded.includes("synthetic"),
      );
      if (mode === "hold") {
        received.resolve();
        await release.promise;
      }
      if (mode === "429" || mode === "421" || mode === "404") {
        response
          .writeHead(Number(mode))
          .end(JSON.stringify({ error: { message: "synthetic refusal" } }));
        return;
      }
      if (mode === "307") {
        response.writeHead(307, { Location: "/unexpected" }).end();
        return;
      }
      response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
      response.end(completion(mode !== "missing-usage", mode !== "unfinished-terminal"));
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end("synthetic fixture assertion failed");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  context.after(() => {
    release.resolve();
    server.closeAllConnections();
    server.close();
    assert.deepEqual(errors, []);
  });
  const launcher = cliLauncher(
    context,
    {
      ...process.env,
      LOCALAPPDATA: root,
      PI_TEST_SUBSCRIPTION_CONTROL_DIR: root,
      OPENAI_API_KEY: "synthetic-forbidden-key",
      AGENTIC_SDLC_PI_PROFILE: join(root, "untrusted"),
      AGENTIC_SDLC_PI_MODEL: "openai/forbidden",
      PI_TEST_SUBSCRIPTION_ENDPOINT: `http://127.0.0.1:${address.port}`,
      NODE_OPTIONS: `--import=${new URL("./pi-subscription-network.js", import.meta.url).href}`,
    },
    state,
  );
  return {
    root,
    profile,
    state,
    auth,
    credentials,
    requests,
    received: received.promise,
    release: release.resolve,
    start: () => launcher(["--qualify-subscription", "--close-on-input"]),
    resume: (id: string) => launcher(["--qualify-subscription", "--resume", id]),
    launch: launcher,
  };
}
