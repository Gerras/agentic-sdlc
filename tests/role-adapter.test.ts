import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixtureRoleAdapter, FixtureBehavior } from "../src/adapters/fixture-role-adapter.js";
import {
  type IntakeObservation,
  type IntakeRoleInvocation,
  runIntakeRoleAdapter,
} from "../src/adapters/intake-role.js";
import {
  hasRoleFields,
  isRoleRecord,
  type RoleContract,
  type RoleInvocation,
  runRoleAdapter,
} from "../src/adapters/role-adapter.js";

const identity = {
  runId: "be54cc91-b1d9-4cd4-9ccf-3484b422ba0d",
  attemptId: "intake-1",
  generation: 1,
  inputDigest: `sha256:${"a".repeat(64)}`,
};

const invocation: IntakeRoleInvocation = {
  ...identity,
  intake: { status: "ready", initialTaskIds: ["1.1", "1.2"] },
};

const successfulReply = {
  ...identity,
  stage: "observe-intake",
  role: "intake-observer",
  kind: "succeeded",
  output: invocation.intake,
};

test("fixture reports observed intake without treating readiness as feature verification", async () => {
  const adapter = createFixtureRoleAdapter();
  const planning: IntakeRoleInvocation = {
    ...invocation,
    intake: { status: "planning_required", initialTaskIds: [] },
  };

  assert.deepEqual(await runIntakeRoleAdapter(adapter, invocation), {
    kind: "succeeded",
    observation: { status: "ready", initialTaskIds: ["1.1", "1.2"] },
  });
  assert.deepEqual(await runIntakeRoleAdapter(adapter, planning), {
    kind: "succeeded",
    observation: { status: "planning_required", initialTaskIds: [] },
  });
});

test("fixture's malformed result and interrupted result stay distinct", async () => {
  assert.deepEqual(
    await runIntakeRoleAdapter(createFixtureRoleAdapter(FixtureBehavior.InvalidOutput), invocation),
    { kind: "invalid_output" },
  );
  assert.deepEqual(
    await runIntakeRoleAdapter(createFixtureRoleAdapter(FixtureBehavior.Interrupted), invocation),
    { kind: "interrupted" },
  );
});

test("controller boundary rejects mismatched identity or an invented observation", async () => {
  const replies = [
    null,
    { ...successfulReply, runId: "another-run" },
    { ...successfulReply, attemptId: "another-attempt" },
    { ...successfulReply, stage: "another-stage" },
    { ...successfulReply, role: "another-role" },
    { ...successfulReply, generation: 0 },
    { ...successfulReply, inputDigest: "another-manifest" },
    { ...successfulReply, kind: "verified" },
    { ...successfulReply, verified: true },
    { ...successfulReply, output: { ...invocation.intake, status: "planning_required" } },
    { ...successfulReply, output: { ...invocation.intake, initialTaskIds: ["1.1", "other"] } },
    { ...successfulReply, output: { ...invocation.intake, initialTaskIds: ["1.1"] } },
    { ...successfulReply, output: { ...invocation.intake, accepted: true } },
  ];

  for (const reply of replies) {
    const adapter = { invoke: () => Promise.resolve(reply) };
    assert.deepEqual(await runIntakeRoleAdapter(adapter, invocation), { kind: "invalid_output" });
  }
});

test("role failures do not promote untrusted diagnostics to observed results", async () => {
  const adapter = { invoke: () => Promise.reject(new Error("private diagnostic")) };
  assert.deepEqual(await runIntakeRoleAdapter(adapter, invocation), { kind: "failed" });
});

test("adapter receives the immutable intake snapshot and scope for that call", async () => {
  const adapter = {
    invoke(request: RoleInvocation<IntakeObservation>) {
      assert.equal(request.stage, "observe-intake");
      assert.equal(request.role, "intake-observer");
      assert.deepEqual(request.scope, { allowedTools: [], writePaths: [] });
      assert.ok(Object.isFrozen(request));
      assert.ok(Object.isFrozen(request.scope));
      assert.ok(Object.isFrozen(request.scope.allowedTools));
      assert.ok(Object.isFrozen(request.scope.writePaths));
      assert.ok(Object.isFrozen(request.input));
      assert.ok(Object.isFrozen(request.input.initialTaskIds));
      assert.notEqual(request.input.initialTaskIds, invocation.intake.initialTaskIds);
      return Promise.resolve(successfulReply);
    },
  };

  assert.deepEqual(await runIntakeRoleAdapter(adapter, invocation), {
    kind: "succeeded",
    observation: invocation.intake,
  });
});

test("abort before dispatch does not invoke the role", async () => {
  let calls = 0;
  const result = await runIntakeRoleAdapter(
    {
      invoke() {
        calls += 1;
        return Promise.resolve(successfulReply);
      },
    },
    invocation,
    AbortSignal.abort(),
  );

  assert.deepEqual(result, { kind: "interrupted" });
  assert.equal(calls, 0);
});

test("abort during dispatch interrupts the call and excludes a late successful reply", async () => {
  const abort = new AbortController();
  const reply = Promise.withResolvers<unknown>();
  const adapter = {
    invoke(_input: RoleInvocation<IntakeObservation>, signal: AbortSignal) {
      assert.equal(signal, abort.signal);
      return reply.promise;
    },
  };
  const completion = runIntakeRoleAdapter(adapter, invocation, abort.signal);

  abort.abort();
  assert.deepEqual(await completion, { kind: "interrupted" });
  reply.resolve(successfulReply);
});

test("a synthetic stage supplies its own input preparation and output validation", async () => {
  type Input = Readonly<{ max: number }>;
  type Output = Readonly<{ count: number }>;
  const stageIdentity = { ...identity, stage: "example-stage", role: "counter" };
  const request: RoleInvocation<Input> = {
    ...stageIdentity,
    scope: { allowedTools: [], writePaths: [] },
    input: { max: 2 },
  };
  const contract: RoleContract<Input, Output> = {
    prepareInput(input) {
      if (!Number.isSafeInteger(input.max) || input.max < 0) {
        throw new Error("Invalid count limit");
      }
      return Object.freeze({ ...input });
    },
    readOutput(value, input) {
      if (
        isRoleRecord(value) &&
        hasRoleFields(value, ["count"]) &&
        typeof value.count === "number" &&
        Number.isSafeInteger(value.count) &&
        value.count >= 0 &&
        value.count <= input.max
      ) {
        return { count: value.count };
      }
      return undefined;
    },
  };
  const adapter = (output: unknown) => ({
    invoke(received: RoleInvocation<Input>) {
      assert.ok(Object.isFrozen(received.input));
      return Promise.resolve({ ...stageIdentity, kind: "succeeded", output });
    },
  });

  assert.deepEqual(await runRoleAdapter(adapter({ count: 1 }), request, contract), {
    kind: "succeeded",
    output: { count: 1 },
  });
  assert.deepEqual(await runRoleAdapter(adapter({ count: "1" }), request, contract), {
    kind: "invalid_output",
  });
  assert.deepEqual(await runRoleAdapter(adapter({ count: 3 }), request, contract), {
    kind: "invalid_output",
  });
  await assert.rejects(
    runRoleAdapter(adapter({ count: 0 }), { ...request, input: { max: -1 } }, contract),
    /Invalid count limit/,
  );
});
