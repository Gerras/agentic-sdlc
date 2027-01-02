import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../v2/candidate.js";
import { displayedRoute } from "../v2/cli-provider.js";
import { revisitRequest, startRequest } from "../v2/request-start.js";
import { bugReport, example, requestProject } from "./fixtures/pi-request.js";
import { writeFixture } from "./fixtures/project.js";

for (const scenario of ["reproduced", "passing", "configured", "moved"] as const) {
  test(`draft eligibility and reproduction before authorization (${scenario})`, async (t) => {
    const { project, stateDir, env, provider } = await requestProject(t);
    const commit = () =>
      git(
        project,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-qm",
        "Next revision",
      );
    if (scenario === "configured") {
      writeFixture(project, { "app/openspec/harness.json": JSON.stringify({ checks: [] }) });
      git(project, "add", "app/openspec/harness.json");
      commit();
    }
    const route = await displayedRoute(
      project,
      env.AGENTIC_SDLC_PI_PROFILE,
      env.AGENTIC_SDLC_PI_MODEL,
    );
    const question = await startRequest({
      ...route,
      project,
      stateDir,
      specRoot: "app/openspec",
      revision: "HEAD",
      requestKey: "draft",
      maximumSubmissions: 14,
      request: `${bugReport} Use examples.${scenario === "passing" ? " Already passes." : ""}`,
    });
    const { runId } = question;
    const reply = {
      model: route.model,
      profile: route.profile,
      modelDigest: route.expectedModelDigest,
    };
    assert.ok(question.turn);
    const wrong = { ...reply, approve: true as const, token: question.turn.token };
    const approve = (token: string) =>
      revisitRequest(project, stateDir, runId, { ...wrong, token });
    await assert.rejects(approve(wrong.token), /regression example/u);
    const draft = await revisitRequest(project, stateDir, runId, {
      ...reply,
      feedback: example,
      token: wrong.token,
    });
    assert.ok(draft.turn?.response.kind === "draft");
    const { token } = draft.turn;
    await assert.rejects(approve(wrong.token), /stale/u);
    await assert.rejects(
      revisitRequest(project, stateDir, runId, { ...wrong, token, modelDigest: "different" }),
      /stale/u,
    );
    if (scenario === "reproduced") {
      const result = await approve(token);
      assert.equal(result.ready, false);
      assert.deepEqual(result.approved?.proof.failures, [1, 2]);
      assert.deepEqual(await approve(token), result);
      await assert.rejects(
        revisitRequest(project, stateDir, runId, { ...reply, feedback: "Revise", token }),
        /unavailable/u,
      );
    } else {
      if (scenario === "moved") {
        commit();
      }
      const reasons = {
        moved: /Revision changed/u,
        configured: /existing project policy/u,
        passing: /reproduce the bug/u,
      };
      await assert.rejects(approve(token), reasons[scenario]);
      assert.deepEqual(await revisitRequest(project, stateDir, runId), draft);
    }
    assert.equal(provider.arrivals.length, 6);
    assert.equal(git(project, "status", "--porcelain"), "");
  });
}
