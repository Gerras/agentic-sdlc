import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type PolicyEvent,
  projectPolicy,
  readPolicyEvent,
} from "../src/controller/policy/routing.js";
import { context, observe, requestFor, taskStatus } from "./fixtures/policy-routing.js";

const routine = observe(["src/export.ts"]);
const expansion = observe(["src/export.ts", "migrations/export.sql"]);

test("withdrawing an unapproved expansion releases routine work with a fresh grant", () => {
  const initially = taskStatus("export").prospectiveGrant;
  assert.equal(
    initially?.key,
    "sha256:7f8bb64ea1084e8c4b9d6cbe47b0ddfc5ddd876894cc753734d20a11280bda67",
  );
  const expansionKey = requestFor([expansion]);
  const events = [expansion, routine];
  const restored = taskStatus("export", events);
  assert.equal(restored.risk, "high");
  assert.ok(restored.stages.includes("review"));
  assert.deepEqual(restored.pendingChecks, ["export-unit"]);
  assert.deepEqual(projectPolicy(context, events).eligibleTaskIds, ["export", "docs"]);
  assert.equal(restored.approvalRequest, undefined);
  assert.equal(restored.approval, undefined);
  assert.ok(restored.prospectiveGrant);
  assert.notEqual(restored.prospectiveGrant.key, initially?.key);
  assert.notEqual(requestFor([...events, expansion]), expansionKey);

  const escalate = { kind: "escalate", taskId: "export", reason: "Maintainer review" } as const;
  const held = taskStatus("export", [expansion, escalate, routine]);
  assert.equal(held.escalation, escalate.reason);
  assert.ok(held.approvalRequest);
  assert.equal(held.prospectiveGrant, undefined);
  const critical = taskStatus("export", [observe([], "candidate-a", "external_effect"), routine]);
  assert.equal(critical.risk, "critical");
  assert.ok(critical.approvalRequest);
  assert.equal(critical.prospectiveGrant, undefined);
});

test("replay accepts the exact legacy approval for a withdrawn expansion", () => {
  const history = [expansion, routine];
  const legacy = {
    kind: "approve",
    taskId: "export",
    requestKey: "sha256:19e2e97ed7f1a68ba8f07dbc3bbbeca5e39a4366ea1ec1228f2beaae93d7c480",
  } as const;
  assert.deepEqual(projectPolicy(context, [...history, legacy]), projectPolicy(context, history));
  assert.throws(() => projectPolicy(context, history, legacy), /current request key/);
  assert.throws(
    () =>
      projectPolicy(context, [...history, { ...legacy, requestKey: `${legacy.requestKey}-wrong` }]),
    /current request key/,
  );
});

test("a legacy class-only command approval replays while the class remains blocked", () => {
  const command = observe(routine.scope, routine.revision, "privileged_command");
  const legacy = {
    kind: "approve",
    taskId: "export",
    requestKey: "sha256:5e264b8616197ad77dd340eb11653bb7162975c750df9abebd301453a2550a7f",
  } as const;
  const blocked = taskStatus("export", [command, legacy]);
  assert.equal(blocked.risk, "high");
  assert.equal(blocked.awaitingOperation, true);
  assert.equal(blocked.approvalRequest, undefined);
  assert.equal(blocked.approval, undefined);
  assert.equal(blocked.prospectiveGrant, undefined);
  assert.throws(() => projectPolicy(context, [command], legacy), /current request key/);
});

test("a privileged or external grant binds the exact operation and destination", () => {
  for (const action of ["privileged_command", "external_effect"] as const) {
    const generic = observe(routine.scope, routine.revision, action);
    assert.deepEqual(projectPolicy(context, [generic]).eligibleTaskIds, ["docs"]);
    const details = { operation: "publish --channel preview", destination: "dev/export" };
    const exact = readPolicyEvent({ ...generic, details });
    const request = taskStatus("export", [generic, exact]).approvalRequest;
    assert.ok(request);
    assert.deepEqual(request.details, details);
    const approve: PolicyEvent = { kind: "approve", taskId: "export", requestKey: request.key };
    const history = [generic, exact, approve];
    const approved = taskStatus("export", history);
    assert.deepEqual(approved.approval?.details, details);
    assert.deepEqual(approved.prospectiveGrant?.details, details);
    for (const updated of [
      { ...details, operation: "publish --channel stable" },
      { ...details, destination: "prod/export" },
    ]) {
      const changed = readPolicyEvent({ ...generic, details: updated });
      const otherRequest = requestFor([generic, changed]);
      assert.notEqual(otherRequest, request.key);
      assert.throws(
        () => projectPolicy(context, [generic, changed], approve),
        /current request key/,
      );
      const after = [...history, changed];
      assert.equal(taskStatus("export", after).prospectiveGrant, undefined);
      assert.notEqual(requestFor(after), request.key);
      assert.throws(() => projectPolicy(context, after, approve), /current request key/);
      const restored = [...after, exact];
      assert.notEqual(requestFor(restored), request.key);
      assert.equal(taskStatus("export", restored).prospectiveGrant, undefined);
    }
  }
});

test("operation details are accepted only as a complete pair on the matching action classes", () => {
  const generic = observe([], routine.revision, "external_effect");
  for (const details of [
    { operation: "publish" },
    { operation: "publish", destination: "" },
    { operation: "publish", destination: " dev/export" },
    { operation: "publish", destination: "dev/export", grant: "extra" },
  ]) {
    assert.throws(() => readPolicyEvent({ ...generic, details }), /operation|destination/i);
  }
  assert.throws(
    () =>
      readPolicyEvent({ ...routine, details: { operation: "publish", destination: "dev/export" } }),
    /does not accept operation details/,
  );
});
