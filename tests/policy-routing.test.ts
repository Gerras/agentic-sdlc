import assert from "node:assert/strict";
import { test } from "node:test";
import {
  projectPolicy,
  readPolicyEvent,
  readRiskPolicy,
} from "../src/controller/policy/routing.js";
import { context, observe, requestFor, taskStatus } from "./fixtures/policy-routing.js";

test("low risk takes the short path and independent work remains initially eligible", () => {
  const status = projectPolicy(context, []);
  assert.deepEqual(status.eligibleTaskIds, ["export", "docs"]);
  const low = taskStatus("export");
  assert.equal(low.risk, "low");
  assert.deepEqual(low.stages, ["plan", "implement", "verify", "accept"]);
  assert.deepEqual(low.pendingChecks, ["export-unit"]);
  assert.equal(low.approvalRequest, undefined);
  assert.ok(low.prospectiveGrant);
  assert.deepEqual(low.prospectiveGrant.scope, ["src/export.ts"]);
  assert.equal(low.prospectiveGrant.revision, "manifest-a");
  const high = taskStatus("later");
  assert.equal(high.risk, "high");
  assert.deepEqual(high.stages, [
    "architecture",
    "plan",
    "implement",
    "verify",
    "review",
    "accept",
  ]);
  assert.equal(high.prospectiveGrant, undefined);
});

test("an observed contract change raises risk and holds the affected task for a scoped decision", () => {
  const events = [
    observe(["src/export.ts", "contracts/export.ts"], "candidate-a", "contract_change"),
  ];
  const status = projectPolicy(context, events);
  assert.deepEqual(status.eligibleTaskIds, ["docs"]);
  const blocked = taskStatus("export", events);
  assert.equal(blocked.risk, "high");
  assert.ok(blocked.stages.includes("architecture"));
  assert.ok(blocked.stages.includes("review"));
  assert.equal(blocked.prospectiveGrant, undefined);
  assert.deepEqual(blocked.approvalRequest, {
    key: requestFor(events),
    action: "contract_change",
    scope: ["contracts/export.ts", "src/export.ts"],
    revision: "candidate-a",
  });
  assert.throws(
    () =>
      projectPolicy(context, [
        ...events,
        { kind: "approve", taskId: "docs", requestKey: requestFor(events) },
      ]),
    /current request key/,
  );
  const approve = { kind: "approve", taskId: "export", requestKey: requestFor(events) } as const;
  const approved = [...events, approve, approve];
  assert.deepEqual(projectPolicy(context, approved).eligibleTaskIds, ["export", "docs"]);
  const granted = taskStatus("export", approved).prospectiveGrant;
  assert.ok(granted);
  assert.equal(granted.action, "contract_change");
  assert.equal(granted.revision, "candidate-a");
  assert.notEqual(granted.key, approve.requestKey);
  assert.deepEqual(taskStatus("export", approved).approval, blocked.approvalRequest);
  assert.equal(taskStatus("docs", approved).approval, undefined);
  assert.deepEqual(
    projectPolicy(context, approved),
    projectPolicy(context, approved.map(readPolicyEvent)),
  );
});

test("a request key and grant cannot return after scope, revision or action changes", () => {
  const first = observe(["migrations/users.sql"]);
  const originalKey = requestFor([first]);
  const approve = { kind: "approve", taskId: "export", requestKey: originalKey } as const;
  const before = [first, approve];
  const originalGrant = taskStatus("export", before).prospectiveGrant;
  assert.ok(originalGrant);
  for (const changed of [
    observe(["migrations/accounts.sql"]),
    observe(first.scope, "candidate-b"),
    observe(first.scope, first.revision, "contract_change"),
  ]) {
    const after = [...before, changed];
    assert.deepEqual(projectPolicy(context, after).eligibleTaskIds, ["docs"]);
    assert.notEqual(requestFor(after), originalKey);
    assert.throws(() => projectPolicy(context, [...after, approve]), /current request key/);
    const roundTrip = [...after, first];
    const currentKey = requestFor(roundTrip);
    assert.notEqual(currentKey, originalKey);
    assert.throws(() => projectPolicy(context, [...roundTrip, approve]), /current request key/);
    const reapproved = taskStatus("export", [...roundTrip, { ...approve, requestKey: currentKey }]);
    assert.notEqual(reapproved.prospectiveGrant?.key, originalGrant.key);
  }
  const backInScope = taskStatus("export", [...before, observe(["src/export.ts"], "candidate-b")]);
  assert.equal(backInScope.risk, "high");
  assert.equal(backInScope.approvalRequest, undefined);
  assert.equal(backInScope.approval, undefined);
  assert.ok(backInScope.prospectiveGrant);
  assert.notEqual(backInScope.prospectiveGrant.key, originalGrant.key);
});

test("informational review keeps a grant active and escalation only blocks its own task", () => {
  const review = readPolicyEvent({
    kind: "informational",
    taskId: "export",
    reason: "Optional review",
  });
  const before = taskStatus("export").prospectiveGrant;
  assert.deepEqual(projectPolicy(context, [review]).eligibleTaskIds, ["export", "docs"]);
  assert.deepEqual(taskStatus("export", [review]).prospectiveGrant, before);
  assert.deepEqual(taskStatus("export", [review]).informational, ["Optional review"]);
  const escalation = readPolicyEvent({
    kind: "escalate",
    taskId: "export",
    reason: "Needs maintainer",
  });
  const held = [review, escalation];
  assert.deepEqual(projectPolicy(context, held).eligibleTaskIds, ["docs"]);
  assert.equal(taskStatus("export", held).escalation, "Needs maintainer");
  const approve = { kind: "approve", taskId: "export", requestKey: requestFor(held) } as const;
  const released = [...held, approve];
  assert.deepEqual(projectPolicy(context, released).eligibleTaskIds, ["export", "docs"]);
  assert.equal(taskStatus("export", released).escalation, undefined);
  assert.notEqual(taskStatus("export", released).prospectiveGrant?.key, before?.key);

  const escalatedAgain = [...released, escalation];
  assert.notEqual(requestFor(escalatedAgain), approve.requestKey);
  assert.throws(() => projectPolicy(context, [...escalatedAgain, approve]), /current request key/);
});

test("critical work requires a decision from the start and incomplete planning grants nothing", () => {
  const policy = readRiskPolicy({ tasks: { export: "critical" } });
  assert.deepEqual(projectPolicy({ ...context, policy }, []).eligibleTaskIds, ["docs"]);
  assert.ok(taskStatus("export", [], { ...context, policy }).approvalRequest);
  const planning = {
    ...context,
    policy,
    initialTaskIds: [],
    tasks: [{ id: "export" }],
  };
  assert.deepEqual(projectPolicy(planning, []).eligibleTaskIds, []);
  const held = taskStatus("export", [], planning);
  assert.equal(held.approvalRequest, undefined);
  assert.equal(held.prospectiveGrant, undefined);
  assert.throws(() => projectPolicy(planning, [observe([])]), /not initially eligible/);
  assert.throws(
    () => projectPolicy(context, [{ kind: "escalate", taskId: "later", reason: "later" }]),
    /not initially eligible/,
  );
});

test("equal canonical observations preserve approval, and keys bind their run and manifest", () => {
  const event = observe(["docs\\guide.md", "src/export.ts"]);
  const request = taskStatus("export", [event], context).approvalRequest;
  assert.ok(request);
  const approve = { kind: "approve", taskId: "export", requestKey: request.key } as const;
  const current = [event, approve];
  const equivalent = observe(["src/export.ts", "docs/guide.md", "src/export.ts"]);
  assert.deepEqual(
    projectPolicy(context, [...current, equivalent]),
    projectPolicy(context, current),
  );
  assert.throws(
    () => projectPolicy({ ...context, runId: "run-b" }, current),
    /current request key/,
  );
  assert.throws(
    () => projectPolicy({ ...context, manifestDigest: "manifest-b" }, current),
    /current request key/,
  );
});
