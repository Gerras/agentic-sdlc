import assert from "node:assert/strict";
import { once } from "node:events";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { zstdDecompressSync } from "node:zlib";
import { checkout, git } from "../../v2/candidate.js";
import type { pilotReport } from "../../v2/pilot-report.js";
import { writeFixture } from "./intake-cli.js";
import { cliLauncher } from "./pi-cli-launch.js";
import { pilotScript, syntheticBaseline, syntheticSlot } from "./pi-pilot-script.js";
import { syntheticToken } from "./pi-subscription.js";

/** The shareable actual pilot CLI report shape. */
export type PilotReport = ReturnType<typeof pilotReport>;

/** Reads the actual redacted result from the production subprocess. */
export function reportPilot(stdout: string): PilotReport {
  const value: unknown = JSON.parse(stdout);
  assert.ok(value && typeof value === "object" && "runId" in value && "budget" in value);
  return value as PilotReport;
}

/** Creates a disposable external Git supervisor with the compiled harness and a synthetic adopting base. */
export async function pilotFixture(
  context: TestContext,
  repair: boolean | "check" = false,
  expireAfter?: number,
  terminal = false,
) {
  const directory = mkdtempSync(join(tmpdir(), "pi-live-pilot-fixture-"));
  context.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
  const supervisor = join(directory, "supervisor");
  mkdirSync(supervisor);
  // Frozen approval data makes the regression independent of the real pilot lifecycle.
  const approved: unknown = JSON.parse(
    readFileSync(join(process.cwd(), "tests/fixtures/pi-pilot-approval.json"), "utf8"),
  );
  assert.ok(approved && typeof approved === "object" && !Array.isArray(approved));
  assert.ok(Object.values(approved).every((value) => typeof value === "string"));
  writeFixture(supervisor, approved as Record<string, string>);
  for (const file of ["package.json", "bun.lock", ".gitignore", ".gitattributes"]) {
    cpSync(join(process.cwd(), file), join(supervisor, file));
  }
  mkdirSync(join(supervisor, "v2"));
  git(supervisor, "init", "-q", "--object-format=sha1");
  // The synthetic project is a deliberately trivial CLI fixture. Its source is never
  // the production file or the future live patch.
  writeFileSync(
    join(supervisor, "v2", "cli.ts"),
    [
      ...syntheticBaseline.map((line) => `console.log(${JSON.stringify(line)});`),
      syntheticSlot,
      "",
    ].join("\n"),
  );
  git(supervisor, "add", ".");
  git(
    supervisor,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "synthetic pilot base",
  );
  const base = git(supervisor, "rev-parse", "HEAD").trim();
  cpSync(join(process.cwd(), "dist"), join(supervisor, "dist"), { recursive: true });
  // Resolve dependencies through the disposable parent, keeping the Git supervisor clean.
  symlinkSync(
    realpathSync(join(process.cwd(), "node_modules")),
    join(directory, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.equal(git(supervisor, "status", "--porcelain"), "");
  const project = join(directory, "adopter");
  checkout(supervisor, project, base);
  const profile = join(directory, "agentic-sdlc", "pi-subscription");
  mkdirSync(profile, { recursive: true });
  /** Changes only the synthetic credentials to exercise native refresh and explicit reauthentication. */
  function credentials(kind: "oauth" | "expired" | "absent") {
    writeFileSync(
      join(profile, "auth.json"),
      JSON.stringify(
        kind === "absent"
          ? {}
          : {
              "openai-codex": {
                type: "oauth",
                access: syntheticToken,
                refresh: "synthetic-refresh",
                expires: kind === "expired" ? Date.now() - 1000 : Date.now() + 3600000,
              },
            },
      ),
    );
  }
  credentials("oauth");
  const state = join(directory, "state");
  mkdirSync(state);
  const payloads: Record<string, unknown>[] = [];
  const arrivals: { path: string; sendId: string | undefined; bytes: number }[] = [];
  const errors: unknown[] = [];
  const reply = pilotScript(repair, payloads);
  const server = createServer(async (request, response) => {
    const id = request.headers["x-agentic-sdlc-send-id"];
    const entry = {
      path: request.url ?? "",
      sendId: typeof id === "string" ? id : undefined,
      bytes: 0,
    };
    arrivals.push(entry);
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        const b = Buffer.from(chunk);
        entry.bytes += b.length;
        chunks.push(b);
      }
      assert.equal(request.method, "POST");
      if (entry.path === "/oauth/token") {
        assert.ok(Buffer.concat(chunks).toString().includes("synthetic-refresh"));
        response.writeHead(401).end(JSON.stringify({ error: "synthetic refresh refused" }));
        return;
      }
      assert.equal(entry.path, "/backend-api/codex/responses");
      assert.equal(request.headers.authorization, `Bearer ${syntheticToken}`);
      assert.equal(request.headers["content-encoding"], "zstd");
      assert.ok(entry.sendId);
      const decoded = zstdDecompressSync(Buffer.concat(chunks)).toString();
      assert.ok(
        !decoded
          .replaceAll("\\\\", "/")
          .replaceAll("\\", "/")
          .toLowerCase()
          .includes(directory.replaceAll("\\", "/").toLowerCase()),
      );
      assert.ok(!decoded.includes("<cwd>") && !decoded.includes("synthetic-refresh"));
      const payload: unknown = JSON.parse(decoded);
      assert.ok(payload && typeof payload === "object" && !Array.isArray(payload));
      const frames = reply(payload as Record<string, unknown>);
      if (payloads.length === expireAfter) {
        credentials("expired");
      }
      response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
      response.end(frames);
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end("synthetic fixture failure");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  context.after(() => {
    server.closeAllConnections();
    server.close();
    assert.deepEqual(errors, []);
  });
  const env = {
    ...process.env,
    LOCALAPPDATA: directory,
    OPENAI_API_KEY: "synthetic-forbidden",
    PI_TEST_SUBSCRIPTION_ENDPOINT: `http://127.0.0.1:${address.port}`,
    PI_TEST_SUBSCRIPTION_CONTROL_DIR: directory,
    NODE_OPTIONS: `--import=${new URL("./pi-subscription-network.js", import.meta.url).href}`,
  };
  const launch = cliLauncher(context, env, state, supervisor);
  const delivery = terminal
    ? cliLauncher(
        context,
        {
          ...env,
          NODE_OPTIONS: `${env.NODE_OPTIONS} --import=${new URL("./pi-progress-tty.js", import.meta.url).href}`,
        },
        state,
        supervisor,
      )
    : launch;
  const args = [
    "--subscription-delivery",
    "--project",
    project,
    "--revision",
    base,
    "--change",
    "add-repair-approval-help",
    "--max-submissions",
    "14",
    "--await-repair-approval",
  ];
  return {
    credentials,
    supervisor,
    project,
    state,
    base,
    arrivals,
    payloads,
    args,
    launch,
    original: readFileSync(join(project, "v2", "cli.ts")),
    start: () => delivery(args),
    resume: (runId: string, token?: string) =>
      delivery([
        "--subscription-delivery",
        "--resume",
        runId,
        ...(token ? ["--decision", token] : []),
      ]),
  };
}
