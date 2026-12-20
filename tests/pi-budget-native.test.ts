import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { budgetAccess } from "../v2/inference-access.js";
import { readBudget, releaseUnsent, settleSend } from "../v2/inference-budget.js";
import { bindInference, inferenceEndpoint } from "../v2/inference-transport.js";
import { Role } from "../v2/roles.js";
import { event } from "./fixtures/pi-recovery.js";
import { nativeBudget, transportProbe } from "./fixtures/pi-transport-probe.js";

for (const status of [429, 307] as const) {
  test(`pinned native stream/fetch request gap reproduced for ${status}`, async (context) => {
    const probe = await transportProbe(context, { firstStatus: status });
    const session = await probe.session();
    let streams = 0;
    let fetches = 0;
    const original = session.agent.streamFunction;
    session.agent.streamFunction = (model, transcript, options) => {
      streams += 1;
      return original(model, transcript, {
        ...options,
        maxRetries: status === 429 ? 1 : 0,
        fetch: (input, init) => {
          fetches += 1;
          return fetch(input, init);
        },
      });
    };
    await session.prompt("Reply once.");
    assert.equal(session.getLastAssistantText(), "done");
    assert.equal(streams, 1);
    assert.equal(fetches, status === 429 ? 2 : 1);
    assert.equal(probe.posts.length, 2);
  });
}

test("native streaming stays live and a completed response without usage has null observed usage", async (context) => {
  const finish = Promise.withResolvers<void>();
  const probe = await transportProbe(context, {
    usage: false,
    afterFirstChunk: () => finish.promise,
  });
  context.after(() => finish.resolve());
  const { harness, root } = await nativeBudget(context, 1);
  const controller = new AbortController();
  const access = budgetAccess(
    {
      conversationId: root.id,
      signal: controller.signal,
      commit: async (change, c) => {
        await root.commit(change, c);
      },
    },
    ctx,
  );
  const session = await probe.session();
  const unbind = bindInference(
    session,
    access,
    Role.Planner,
    randomUUID(),
    inferenceEndpoint(probe.endpoint),
  );
  context.after(unbind);
  const updated = Promise.withResolvers<void>();
  const unsubscribe = session.agent.subscribe((event) => {
    if (event.type === "message_update" && event.message.role === "assistant") {
      updated.resolve();
    }
  });
  context.after(unsubscribe);
  const prompt = session.prompt("Reply once.");
  // The original AgentSession must receive its streaming update while the endpoint still holds the final chunk.
  await event(updated.promise);
  const held = await readBudget(harness, root.id, ctx);
  assert.equal(held.held, 1);
  assert.equal(probe.posts.length, 1);
  assert.equal(held.reservations[0]?.sendId, probe.posts[0]?.identity);
  finish.resolve();
  await prompt;
  const settled = await readBudget(harness, root.id, ctx);
  assert.equal(settled.settled, 1);
  assert.equal(settled.held, 0);
  assert.equal(settled.observedResponses, 0);
  assert.equal(settled.reservations[0]?.usage, null);
  assert.equal(settled.observedUsage.totalTokens, 0);
  assert.equal(session.getLastAssistantText(), "done");
  assert.equal(session.cacheWarmingStatus?.state, "inactive");
  assert.match(session.cacheWarmingStatus?.reason ?? "", /disabled|off/u);
});

test("proven unsent reservation releases capacity, actual retry settles once and conflicting receipts fail", async (context) => {
  const probe = await transportProbe(context);
  const { harness, root } = await nativeBudget(context, 1);
  const controller = new AbortController();
  let abortNext = true;
  const access = budgetAccess(
    {
      conversationId: root.id,
      signal: controller.signal,
      commit: async (change, c) => {
        await root.commit(change, c);
        // Cancel at the actual native commit boundary, before native fetch can enter.
        if (abortNext) {
          abortNext = false;
          controller.abort();
        }
      },
    },
    ctx,
  );
  const initial = await probe.session();
  const firstUnbind = bindInference(
    initial,
    access,
    Role.Planner,
    randomUUID(),
    inferenceEndpoint(probe.endpoint),
  );
  await initial.prompt("Reply once.");
  firstUnbind();
  const released = await readBudget(harness, root.id, ctx);
  assert.equal(probe.posts.length, 0);
  assert.equal(released.remaining, 1);
  assert.ok(released.released >= 1);
  assert.equal(released.held, 0);
  const old = released.reservations[0];
  assert.ok(old);
  assert.equal(old.status, "released");

  const retry = await probe.session();
  const retryAccess = budgetAccess(
    {
      conversationId: root.id,
      signal: new AbortController().signal,
      commit: async (change, c) => {
        await root.commit(change, c);
      },
    },
    ctx,
  );
  const unbind = bindInference(
    retry,
    retryAccess,
    Role.Planner,
    randomUUID(),
    inferenceEndpoint(probe.endpoint),
  );
  await retry.prompt("Reply once.");
  unbind();
  const settled = await readBudget(harness, root.id, ctx);
  assert.equal(probe.posts.length, 1);
  assert.equal(settled.remaining, 0);
  assert.equal(settled.settled, 1);
  const receipt = settled.reservations.at(-1);
  assert.ok(receipt?.usage);
  assert.equal(receipt.status, "settled");
  assert.equal(probe.posts[0]?.identity, receipt.sendId);
  assert.notEqual(receipt.sendId, old.sendId);
  assert.equal(receipt.usage.totalTokens, 6);
  const usage = receipt.usage;
  await root.commit(
    (tx) =>
      settleSend(tx, root.id, receipt.sendId, 200, {
        totalTokens: usage.totalTokens,
        cacheWrite: usage.cacheWrite,
        cacheRead: usage.cacheRead,
        output: usage.output,
        input: usage.input,
      }),
    ctx,
  );
  assert.deepEqual(await readBudget(harness, root.id, ctx), settled);
  await assert.rejects(
    root.commit((tx) => settleSend(tx, root.id, receipt.sendId, 429, null), ctx),
    /conflicting inference settlement/u,
  );
  await assert.rejects(
    root.commit(
      (tx) => settleSend(tx, root.id, receipt.sendId, 200, { ...usage, output: usage.output + 1 }),
      ctx,
    ),
    /conflicting inference settlement/u,
  );
  await assert.rejects(
    root.commit((tx) => settleSend(tx, root.id, old.sendId, 200, null), ctx),
    /conflicting inference settlement/u,
  );
  await assert.rejects(
    root.commit((tx) => settleSend(tx, root.id, randomUUID(), 200, null), ctx),
    /conflicting inference settlement/u,
  );
  await assert.rejects(
    root.commit((tx) => releaseUnsent(tx, root.id, receipt.sendId), ctx),
    /Cannot release/u,
  );
  assert.deepEqual(await readBudget(harness, root.id, ctx), settled);
});
