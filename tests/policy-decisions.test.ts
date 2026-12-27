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
  assert.ok(initially);
  const expansionKey = requestFor([expansion]);
  const events = [expansion, routine];
  const restored = taskStatus("export", events);
  assert.equal(restored.risk, "high");
  assert.ok(restored.stages.includes("review"));
  assert.deepEqual(restored.pendingChecks, ["export-unit"]);
  assert.deepEqual(projectPolicy(context, events).eligibleTaskIds, ["export", "docs"]);
  assert.throws(
    () =>
      projectPolicy(context, [
        ...events,
        { kind: "approve", taskId: "export", requestKey: expansionKey },
      ]),
    /current request key/,
  );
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
    assert.throws(() => projectPolicy(context, [generic, approve]), /current request key/);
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
