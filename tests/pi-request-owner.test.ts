import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../v2/candidate.js";
import { displayedRoute } from "../v2/cli-provider.js";
import { revisitRequest, startRequest } from "../v2/request-start.js";
import { bugReport, example, requestProject } from "./fixtures/pi-request.js";

test("one native request retains a clarification, rejects stale replies and seals the private draft", async (t) => {
  const { env, project, stateDir, provider } = await requestProject(t);
  const route = await displayedRoute(
    project,
    env.AGENTIC_SDLC_PI_PROFILE,
    env.AGENTIC_SDLC_PI_MODEL,
  );
  const start = {
    ...route,
    project,
    stateDir,
    specRoot: "app/openspec",
    revision: "HEAD",
    requestKey: "new bug",
    maximumSubmissions: 6,
    request: bugReport,
  };
  const first = await startRequest(start);
  assert.deepEqual(provider.errors, []);
  assert.equal(first.turn?.response.kind, "question", JSON.stringify(first));
  assert.deepEqual(await startRequest(start), first);
  assert.deepEqual(await revisitRequest(project, stateDir, first.runId), first);
  await assert.rejects(startRequest({ ...start, request: "A different request" }), /Conflicting/u);
  assert.ok(first.turn);
  const reply = {
    token: first.turn.token,
    feedback: example,
    model: first.model,
    modelDigest: first.modelDigest,
    profile: first.profile,
  };
  const send = (token: string) =>
    revisitRequest(project, stateDir, first.runId, { ...reply, token });
  await assert.rejects(send("wrong"), /stale/u);
  assert.equal(provider.arrivals.length, 3);
  const revised = await send(reply.token);
  assert.deepEqual(provider.errors, []);
  assert.equal(revised.turn?.response.kind, "draft", JSON.stringify(revised));
  assert.ok(revised.turn && "path" in revised.turn);
  assert.notEqual(first.turn.sessionId, revised.turn.sessionId);
  assert.equal(revised.budget.remaining, 0);
  assert.deepEqual(await revisitRequest(project, stateDir, first.runId), revised);
  await assert.rejects(send(reply.token), /stale/u);
  await assert.rejects(send(revised.turn.token), /unavailable/u);
  const tasks = join(stateDir, revised.turn.path, "tasks.md");
  assert.match(readFileSync(tasks, "utf8"), /missing values blank/u);
  appendFileSync(tasks, "edited");
  await assert.rejects(revisitRequest(project, stateDir, first.runId), /draft changed/u);
  assert.equal(provider.arrivals.length, 6);
  assert.equal(git(project, "status", "--porcelain"), "");
});
