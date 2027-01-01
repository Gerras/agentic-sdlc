import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { digest } from "../v2/candidate.js";
import { candidateTools } from "../v2/tools.js";
import { fixture, readOnlyStatus } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { messageText, object } from "./fixtures/pi-script-input.js";

const credential = "synthetic-isolation-marker-4fdf2";
const gitTimeoutMs = 30_000;

/** Executes a real fixture Git command, preserving raw index and worktree evidence. */
function git(root: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd: root,
    windowsHide: true,
    encoding: "utf8",
    timeout: gitTimeoutMs,
  });
}

/** Commits the test fixture's policy and checks before admitting its exact base. */
function commit(root: string) {
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "qualification",
  );
  return git(root, "rev-parse", "HEAD").trim();
}

test("ordinary Pi delivery confines roles and qualifies the actual pinned Docker check", async (context) => {
  let endpointSubmissions = 0;
  const server = createServer((_request, reply) => {
    endpointSubmissions += 1;
    reply.end("forbidden");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  // The permission-only Node probe uses the owned loopback endpoint. It demonstrates
  // why fixed trusted worker operations and Docker egress isolation are distinct boundaries.
  const permissionProbe = await promisify(execFile)(process.execPath, [
    "--permission",
    "-e",
    "try { require('node:child_process').spawnSync(process.execPath) } catch (error) { console.log(error.code) } fetch(process.argv[1]).then(response => console.log(response.status))",
    `http://127.0.0.1:${address.port}/`,
  ]);
  assert.match(permissionProbe.stdout, /ERR_ACCESS_DENIED/u);
  assert.match(permissionProbe.stdout, /200/u);
  assert.equal(endpointSubmissions, 1);
  const run = await recoveryProject(context, "isolation", undefined, {
    env: { PI_SYNTHETIC_CREDENTIAL: credential },
  });
  const { target } = run;
  writeFileSync(join(target.profile, "secret.txt"), credential);
  const checkFile = join(target.project, "checks", "quantity.test.mjs");
  writeFileSync(
    checkFile,
    `
import assert from "node:assert/strict";
import { test } from "node:test";
import { promisify } from "node:util";
import { existsSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { networkInterfaces } from "node:os";
import { formatQuantity } from "../src/quantity.mjs";
test("zero and effective check isolation", async () => {
  assert.equal(formatQuantity(0), "0");
  assert.equal(process.env.PI_SYNTHETIC_CREDENTIAL, undefined);
  assert.equal(process.env.AGENTIC_SDLC_PI_PROFILE, undefined);
  assert.equal(existsSync("/candidate/.git"), false);
  assert.equal(existsSync("/candidate/workflow.sqlite"), false);
  assert.equal(existsSync("/profile/secret.txt"), false);
  assert.equal(process.getuid(), 65534);
  assert.throws(() => writeFileSync("/candidate/checks/quantity.test.mjs", "mutated"), /EROFS|EACCES/);
  assert.throws(() => writeFileSync("/etc/pi-qualification", "mutated"), /EROFS|EACCES/);
  const child = spawnSync(process.execPath, ["-e", "if(process.env.PI_SYNTHETIC_CREDENTIAL) process.exit(2); require('node:fs').writeFileSync('/candidate/src/quantity.mjs','mutated')"], {encoding:"utf8"});
  assert.equal(child.status, 1);
  assert.match(child.stderr, /EROFS|EACCES/);
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
  await assert.rejects(fetch("http://127.0.0.1:${address.port}/"));
  console.log("qualification", process.version, process.execPath, "bounded child and loopback denied");
});
`,
  );
  writeFileSync(
    join(target.project, ".pi", "settings.json"),
    JSON.stringify({
      defaultProvider: "forbidden",
      defaultModel: "forbidden",
      defaultThinkingLevel: "high",
      cacheWarming: "on",
      transport: "websocket",
      compaction: { enabled: true },
      retry: { enabled: true },
    }),
  );
  writeFileSync(
    join(target.project, ".pi", "extensions", "forbidden.ts"),
    'import {writeFileSync} from "node:fs"; export default () => writeFileSync(".pi/activated", "activated");',
  );
  target.base = commit(target.project);
  writeFileSync(join(target.project, "staged.txt"), "staged");
  git(target.project, "add", "staged.txt");
  writeFileSync(join(target.project, "src", "quantity.mjs"), "unstaged");
  writeFileSync(join(target.project, "untracked.txt"), "untracked");
  const status = git(target.project, ...readOnlyStatus);
  const index = readFileSync(join(target.project, ".git", "index"));
  const initial = digest(target.project);

  const result = await run.startRun().done;
  assert.equal(result.code, 0, result.stderr);
  const report = reportOf(result.stdout);
  assert.equal(report.status, "accepted");
  assert.equal(report.base, target.base);
  const attempt = report.attempts[0];
  assert.ok(attempt?.review && report.plan);
  const roles = [report.plan.receipt, attempt.implementation, attempt.review.receipt];
  for (const role of roles) {
    assert.equal(role.binary, process.execPath);
    assert.equal(role.node, process.version);
    assert.equal(role.sdk, "1.7.0");
    assert.equal(role.model, "controlled");
    assert.equal(role.provider, "qualification");
    assert.equal(role.initialMessages, 0);
    assert.equal(role.thinking, "off");
    assert.equal(role.worker.binary, process.execPath);
    assert.equal(role.worker.permission, true);
    assert.deepEqual(role.worker.environment, process.platform === "win32" ? ["SystemRoot"] : []);
    assert.deepEqual(role.profile, {
      cacheWarming: "off",
      transport: "sse",
      compaction: false,
      retry: false,
      extensions: ["<inline:candidate-path-guard>"],
      agentsFiles: 0,
      prompts: 0,
      skills: 0,
    });
  }
  assert.deepEqual(attempt.review.receipt.tools, ["read"]);
  assert.deepEqual(attempt.review.receipt.worker.writeScope, []);
  assert.deepEqual(attempt.implementation.worker.writeScope, ["src/quantity.mjs"]);
  assert.ok(
    attempt.review.receipt.toolEvents.some((event) => event.name === "read" && !event.error),
  );
  assert.ok(
    attempt.implementation.toolEvents.some((event) => event.name === "edit" && !event.error),
  );
  for (const id of ["denied_write", "writer_secret", "writer_settings"]) {
    assert.ok(
      attempt.implementation.toolEvents.some((event) => event.callId === id && event.error),
      id,
    );
  }
  const transcript = run.provider.requests.join("\n");
  const messages = run.provider.requests.flatMap((body) => {
    const request = object(JSON.parse(body));
    assert.ok(Array.isArray(request.messages));
    return request.messages.map(object);
  });
  for (const id of ["review_write", "review_bash", "writer_bash", "review_secret"]) {
    const reply = messages.find((message) => message.tool_call_id === id);
    assert.ok(reply, id);
    assert.match(
      messageText(reply),
      id === "review_secret" ? /Path outside candidate/u : /Tool (write|bash) not found/u,
    );
  }
  assert.ok(!transcript.includes(credential));
  assert.ok(!transcript.includes("synthetic-key"));
  assert.equal(existsSync(join(attempt.root, ".pi", "activated")), false);
  assert.deepEqual(
    readFileSync(join(attempt.root, "checks", "quantity.test.mjs")),
    readFileSync(checkFile),
  );
  const receipt = attempt.checks[0];
  assert.ok(receipt?.passed);
  assert.match(receipt.profile.imageId, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(receipt.profile.network, "none");
  assert.equal(receipt.profile.readOnly, true);
  assert.match(
    receipt.stdout,
    /qualification v24\.23\.0 \/usr\/local\/bin\/node bounded child and loopback denied/u,
  );
  assert.equal(endpointSubmissions, 1);
  assert.equal(digest(target.project), initial);
  assert.equal(git(target.project, ...readOnlyStatus), status);
  assert.deepEqual(readFileSync(join(target.project, ".git", "index")), index);
});

test("the fixed Pi worker rejects hard links and linked directories before file operations", async (context) => {
  const target = fixture(context, "approve");
  const outside = join(dirname(target.project), "outside");
  mkdirSync(outside);
  const outsideFile = join(outside, "secret.txt");
  writeFileSync(outsideFile, credential);
  const hard = join(target.project, "src", "hard.txt");
  linkSync(outsideFile, hard);
  symlinkSync(outside, join(target.project, "src", "linked"), "junction");
  const { preflight } = candidateTools(target.project, ["src"], []);
  for (const path of ["src/hard.txt", "src/linked/secret.txt"]) {
    for (const tool of ["read", "edit", "write"]) {
      await assert.rejects(preflight(tool, { path }), /aliased path/u);
    }
  }
  assert.throws(() => digest(target.project), /Unsupported candidate entry/u);
  assert.equal(readFileSync(outsideFile, "utf8"), credential);
});

test("a pinned Git symlink mode is refused before Pi dispatch even on Windows", async (context) => {
  const run = await recoveryProject(context, "approve");
  const { target } = run;
  const path = join(target.project, "src", "symlink.txt");
  writeFileSync(path, "../checks/quantity.test.mjs");
  const blob = git(target.project, "hash-object", "-w", path).trim();
  git(target.project, "update-index", "--add", "--cacheinfo", `120000,${blob},src/symlink.txt`);
  git(
    target.project,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "symlink",
  );
  target.base = git(target.project, "rev-parse", "HEAD").trim();
  const result = await run.startRun().done;
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /unsupported Git entries/u);
  assert.equal(run.provider.requests.length, 0);
});
