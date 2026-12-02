import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { isRecord } from "../src/controller/intake/openspec.js";
import { startRun } from "../src/controller/runs/start-run.js";
import {
  BindingSourceKind,
  type WorkflowDefinition,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import {
  DeliveryNode,
  DeliveryPort,
  deliveryWorkflow,
} from "../src/controller/workflow/delivery.js";
import { restoreDeliveryWorkflow } from "../src/controller/workflow/restore.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";
import { change, stockSchema, writeFixture } from "./fixtures/intake-cli.js";
import { createRunFixture, runRows, startRun as startCli } from "./fixtures/run-cli.js";

function omitRepairPort(port: string) {
  return {
    ...deliveryWorkflow,
    transitions: deliveryWorkflow.transitions.map((edge) => {
      if (edge.outcome !== "changes_requested" || edge.route.kind !== "stage") {
        return edge;
      }
      const bindings = edge.route.bindings.filter((binding) => binding.port !== port);
      assert.equal(bindings.length, edge.route.bindings.length - 1);
      return { ...edge, route: { ...edge.route, bindings } };
    }),
  };
}

test("a new start rejects each missing review binding before publishing a change or intent", async (t) => {
  const fixture = createRunFixture(t);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const request = { ...fixture, change, requirement: "Keep missing quantities blank." };

  await assert.rejects(
    startRun(request, "foreign-graph", fixture.stateDir, { ...deliveryWorkflow, id: "other" }),
    /unregistered delivery workflow/i,
  );
  for (const port of ["feedback", "candidate"]) {
    await assert.rejects(
      startRun(request, port, fixture.stateDir, omitRepairPort(port)),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /review.*changes_requested/i);
        assert.ok(error.message.includes(port), error.message);
        return true;
      },
    );
    assert.deepEqual(runRows(fixture), []);
    assert.equal(existsSync(fixture.changeRoot), false);
  }
});

test("CLI start seals the graph and stage versions and a replay retains the original pin", async (t) => {
  const fixture = createRunFixture(t);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const requirement = "Keep missing quantities blank.";
  const key = "retained-start";
  const first = await startCli(fixture, key, ["--requirement", requirement]);
  const [row] = runRows(fixture);
  assert.ok(row && typeof row.manifest_json === "string");
  const manifest: unknown = JSON.parse(row.manifest_json);
  assert.ok(isRecord(manifest));
  assert.deepEqual(manifest.workflow, validateWorkflow(deliveryWorkflow));

  const replay = await startRun(
    { project: fixture.project, specRoot: "openspec", change, requirement },
    key,
    fixture.stateDir,
    omitRepairPort("feedback"),
  );
  assert.equal(replay.runId, first.runId);
  assert.deepEqual(runRows(fixture), [row]);
});

test("restoration keeps sealed edges and checks the installed stage contracts", () => {
  const graph = {
    ...deliveryWorkflow,
    transitions: deliveryWorkflow.transitions.map((edge) => {
      if (edge.route.kind !== "stage" || !edge.route.limit) {
        return edge;
      }
      return {
        ...edge,
        route: { ...edge.route, limit: { ...edge.route.limit, maxTraversals: 3 } },
      };
    }),
  };
  const saved = validateWorkflow(graph);
  assert.notDeepEqual(saved.graph, deliveryWorkflow);
  const serialized: unknown = JSON.parse(JSON.stringify(saved));
  assert.deepEqual(restoreDeliveryWorkflow(serialized), saved);
  assert.throws(() => restoreDeliveryWorkflow({ ...saved, stages: [] }), /stage contracts/);
  assert.throws(
    () => restoreDeliveryWorkflow({ ...saved, graph: { ...graph, nodes: null } }),
    /workflow pin/,
  );
  assert.throws(() => restoreDeliveryWorkflow(undefined), /workflow pin/);
});

test("a pin that cannot be restored from JSON leaves a new change unpublished", async (t) => {
  const fixture = createRunFixture(t);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const request = { ...fixture, change, requirement: "Keep missing quantities blank." };
  for (const annotation of [1n, undefined]) {
    const workflow = { ...deliveryWorkflow, annotation };
    await assert.rejects(
      startRun(request, "unstorable-pin", fixture.stateDir, workflow),
      /workflow pin must be losslessly representable as JSON/,
    );
    assert.equal(existsSync(fixture.changeRoot), false);
    assert.deepEqual(runRows(fixture), []);
  }
});

test("start checks stored binding shapes even for an unreachable node", async (t) => {
  const fixture = createRunFixture(t);
  writeFixture(fixture.specRoot, { "config.yaml": stockSchema });
  const request = { ...fixture, change, requirement: "Keep missing quantities blank." };
  const stage = deliveryWorkflow.nodes.find((node) => node.id === DeliveryNode.Plan)?.stage;
  assert.ok(stage);
  const unreachableId = "unused-planner";

  const graphWithUnusedPlanner = (kind: BindingSourceKind): WorkflowDefinition => ({
    ...deliveryWorkflow,
    nodes: [
      ...deliveryWorkflow.nodes,
      {
        id: unreachableId,
        stage,
        bindings: [
          { port: DeliveryPort.Requirements, source: { kind, port: DeliveryPort.Requirements } },
        ],
      },
    ],
    transitions: [
      ...deliveryWorkflow.transitions,
      ...deliveryWorkflow.transitions
        .filter((edge) => edge.from === DeliveryNode.Plan)
        .map(({ outcome }) => ({
          from: unreachableId,
          outcome,
          route: { kind: WorkflowRouteKind.Terminal, status: WorkflowTerminalStatus.Blocked },
        })),
    ],
  });

  // Simulate graph data supplied by a caller outside TypeScript's type checks.
  const malformed = graphWithUnusedPlanner("unknown" as BindingSourceKind);
  const stored: unknown = JSON.parse(JSON.stringify(validateWorkflow(malformed)));
  assert.throws(() => restoreDeliveryWorkflow(stored), /workflow pin/);
  await assert.rejects(
    startRun(request, "unused-planner", fixture.stateDir, malformed),
    /workflow pin/,
  );
  assert.equal(existsSync(fixture.changeRoot), false);
  assert.deepEqual(runRows(fixture), []);

  const valid = graphWithUnusedPlanner(BindingSourceKind.RunInput);
  await startRun(request, "unused-planner", fixture.stateDir, valid);
  const [row] = runRows(fixture);
  assert.ok(row && typeof row.manifest_json === "string");
  const manifest: unknown = JSON.parse(row.manifest_json);
  assert.ok(isRecord(manifest));
  assert.deepEqual(restoreDeliveryWorkflow(manifest.workflow).graph, valid);
});
