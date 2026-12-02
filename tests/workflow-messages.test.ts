import assert from "node:assert/strict";
import { test } from "node:test";
import { readArtifactRef, readStageMessage } from "../src/controller/workflow/messages.js";

const identity = {
  version: 1,
  runId: "be54cc91-b1d9-4cd4-9ccf-3484b422ba0d",
  nodeId: "review",
  attemptId: "review-1",
};

const findings = { type: "review-findings@1", digest: `sha256:${"1".repeat(64)}` };

test("the version 1 review result and repair invocation survive a JSON round-trip exactly", () => {
  const result = {
    ...identity,
    message: "result",
    outcome: "changes_requested",
    outputs: { findings },
  };
  const invocation = {
    ...identity,
    message: "invoke",
    nodeId: "implement",
    attemptId: "implement-2",
    inputs: {
      plan: { type: "plan@1", digest: `sha256:${"2".repeat(64)}` },
      candidate: { type: "candidate@1", digest: `sha256:${"3".repeat(64)}` },
      feedback: findings,
    },
  };
  for (const message of [result, invocation]) {
    const decoded: unknown = JSON.parse(JSON.stringify(message));
    const accepted = readStageMessage(decoded);
    assert.deepEqual(JSON.parse(JSON.stringify(accepted)), message);
    assert.equal(Object.isFrozen(accepted), true);
  }
});

test("the wire shape remains closed to extra, mixed and missing fields", () => {
  const invocation = { ...identity, message: "invoke", inputs: {} };
  const result = { ...identity, message: "result", outcome: "ok", outputs: {} };
  assert.equal(readStageMessage(invocation).message, "invoke");
  assert.equal(readStageMessage(result).message, "result");

  for (const [invalid, reason] of [
    [null, /object/],
    [[], /object/],
    [{}, /invoke or result/],
    [{ ...invocation, message: "InvOkE" }, /invoke or result/],
    [{ ...invocation, version: "1" }, /version/],
    [{ ...result, version: 2 }, /version/],
    [{ ...invocation, outputs: {} }, /unexpected field "outputs"/],
    [{ ...result, inputs: {} }, /unexpected field "inputs"/],
    [{ ...invocation, outcome: "ok" }, /unexpected field "outcome"/],
    [{ ...result, grant: "extra" }, /unexpected field "grant"/],
    [{ ...identity, message: "invoke" }, /missing field "inputs"/],
    [{ ...identity, message: "result", outputs: {} }, /missing field "outcome"/],
    [{ ...identity, message: "result", outcome: "ok" }, /missing field "outputs"/],
    [{ ...invocation, inputs: [] }, /inputs must be a JSON object/],
    [{ ...result, outputs: null }, /outputs must be a JSON object/],
    [{ ...invocation, inputs: new Date() }, /inputs must be a JSON object/],
  ] as const) {
    assert.throws(() => readStageMessage(invalid), reason);
  }
});

test("identities follow the wire UUID, nonempty ID and envelope rules", () => {
  const message = { ...identity, message: "result", outcome: "ok", outputs: {} };
  for (const runId of [
    42,
    "",
    identity.runId.toUpperCase(),
    `${identity.runId}\n`,
    identity.runId.replace("-4cd4-", "-5cd4-"),
    identity.runId.replace("-9ccf-", "-7ccf-"),
  ]) {
    assert.throws(() => readStageMessage({ ...message, runId }), /runId.*UUIDv4/);
  }
  for (const field of ["nodeId", "attemptId", "outcome"]) {
    assert.throws(() => readStageMessage({ ...message, [field]: "" }), /nonempty string/);
    assert.throws(() => readStageMessage({ ...message, [field]: 0 }), /nonempty string/);
  }
  const opaque = readStageMessage({ ...message, nodeId: " ", attemptId: "worker attempt 1" });
  assert.equal(opaque.nodeId, " ");
  assert.equal(opaque.attemptId, "worker attempt 1");
});

test("ports accept and freeze arbitrary own names and independent artifact references", () => {
  const ref = { ...findings };
  const prototypePort = "__proto__";
  const ports = Object.fromEntries(
    [prototypePort, "constructor", "toString", " ", "候補"].map((name) => [name, ref]),
  );
  const message = { ...identity, message: "invoke", inputs: ports };
  const accepted = readStageMessage(message);
  assert.equal(accepted.message, "invoke");
  assert.equal(Object.getPrototypeOf(accepted.inputs), null);
  assert.equal(Object.isFrozen(accepted.inputs), true);
  assert.deepEqual(Object.keys(accepted.inputs), Object.keys(ports));
  assert.equal(accepted.inputs.hasOwnProperty, undefined);
  for (const name of Object.keys(ports)) {
    assert.equal(Object.hasOwn(accepted.inputs, name), true, name);
    assert.deepEqual(accepted.inputs[name], findings, name);
    assert.equal(Object.isFrozen(accepted.inputs[name]), true, name);
  }

  ref.type = "other@2";
  delete ports[prototypePort];
  message.attemptId = "replaced";
  assert.deepEqual(accepted.inputs[prototypePort], findings);
  assert.equal(accepted.attemptId, identity.attemptId);
  assert.equal(JSON.stringify(accepted).includes('"__proto__"'), true);
  assert.throws(
    () => readStageMessage({ ...message, inputs: { "": findings } }),
    /port name.*nonempty/,
  );
});

test("non-JSON own properties and inherited fields cannot supply envelope or reference data", () => {
  const { runId, ...remaining } = identity;
  const invocation = { ...remaining, message: "invoke", inputs: {} };
  const prototype = { runId };
  assert.throws(
    () => readStageMessage(Object.assign(Object.create(prototype), invocation)),
    /own fields/,
  );
  assert.throws(() => readStageMessage(invocation), /missing field "runId"/);

  const hidden = Object.defineProperty({ ...invocation, runId }, "extra", { value: "hidden" });
  assert.throws(() => readStageMessage(hidden), /own enumerable JSON fields/);
  const symbol = { ...findings, [Symbol("hidden")]: "hidden" };
  assert.throws(() => readArtifactRef(symbol), /own enumerable JSON fields/);
  let getterCalls = 0;
  const accessor = {
    ...findings,
    get type() {
      getterCalls += 1;
      return findings.type;
    },
  };
  assert.throws(() => readArtifactRef(accessor), /own enumerable JSON fields/);
  assert.equal(getterCalls, 0);
});

test("artifact refs contain a versioned type, lowercase SHA-256 digest and no extra data", () => {
  for (const type of ["", "Plan@1", "9-plan@1", "plan", "plan@0", "plan@01", "plan@1\n"]) {
    assert.throws(() => readArtifactRef({ ...findings, type }), /invalid artifact type/);
  }
  for (const digest of [
    "1".repeat(64),
    `sha256:${"1".repeat(63)}`,
    `sha256:${"1".repeat(65)}`,
    `sha256:${"A".repeat(64)}`,
    `${findings.digest}\n`,
  ]) {
    assert.throws(() => readArtifactRef({ ...findings, digest }), /invalid SHA-256 digest/);
  }
  assert.throws(() => readArtifactRef({ ...findings, value: "embedded contents" }), /unexpected/);
  assert.throws(() => readArtifactRef({ type: findings.type }), /missing field "digest"/);
  assert.throws(
    () =>
      readStageMessage({
        ...identity,
        message: "result",
        outcome: "ok",
        outputs: { findings: { type: findings.type } },
      }),
    /outputs port "findings".*missing field "digest"/,
  );
});
