import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { BindingSourceKind } from "../src/controller/workflow/definition.js";
import { openRunStorage } from "../v2/durable-storage.js";
import { operatorWorkflow, validateOperatorWorkflow } from "../v2/operator-scope.js";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";

test("each operator placement requires its own evidence and an unambiguous request", () => {
  const { graph } = operatorWorkflow;
  for (const entry of graph.entries) {
    const other = graph.entries.find((item) => item !== entry);
    assert.ok(other);
    const fromRole = {
      ...entry,
      inputs: { ...entry.inputs, fromRole: { type: "operator-request@1" } },
      bindings: entry.bindings.map((binding) =>
        binding.port === "request"
          ? { ...binding, source: { kind: BindingSourceKind.EntryInput, port: "fromRole" } }
          : binding,
      ),
    };
    const entries = graph.entries.map((item) => (item === entry ? fromRole : item));
    assert.throws(
      () => validateOperatorWorkflow({ ...graph, entries }),
      /Invalid operator request/u,
    );
    const swapped = graph.entries.map((item) =>
      item === entry ? { ...other, id: entry.id } : item,
    );
    assert.throws(
      () => validateOperatorWorkflow({ ...graph, entries: swapped }),
      /Invalid operator evidence/u,
    );
    for (const binding of entry.bindings) {
      const missing = entry.bindings.filter((item) => item !== binding);
      for (const bindings of [missing, [...entry.bindings, binding]]) {
        const entries = graph.entries.map((item) =>
          item === entry ? { ...item, bindings } : item,
        );
        assert.throws(
          () => validateOperatorWorkflow({ ...graph, entries }),
          new RegExp(`entry ${entry.id} .* input ${binding.port}`, "u"),
        );
      }
    }
  }
});

/** Changes only the native version on the disposable waiting task, while no owner is active. */
async function changeVersion(path: string, version: number) {
  const storage = await openRunStorage(path);
  try {
    const { items } = await storage.scanTasks({}, 2, undefined, context);
    const [task] = items;
    assert.ok(task && items.length === 1 && task.state.status === "sleeping");
    const result = await storage.commit(
      [[{ type: "task", value: { ...task, version } }]],
      () => {},
      context,
    );
    assert.equal(result.kind, "stored");
    return task.version;
  } finally {
    await storage.close(context);
  }
}

test("an unsupported delivery version cannot release or replace a waiting Plan", async (t) => {
  const run = await recoveryProject(t, "approve");
  const args = [
    "--project",
    run.target.project,
    "--change",
    change,
    "--request-key",
    "version",
    "--await-plan-approval",
  ];
  const first = await run.launch(args).done;
  assert.equal(first.code, 1, first.stderr);
  const { runId, pending, reportPath } = reportOf(first.stdout);
  assert.ok(pending?.kind === "approve-plan");
  const file = join(run.target.state, runId, "workflow.sqlite");
  const report = readFileSync(reportPath);
  const original = await changeVersion(file, 99);
  for (const action of [
    () => run.launch(["--project", run.target.project, "--change", change, "--history"]),
    () => run.launch(args),
    () => run.resume(runId),
    () => run.resume(runId, `approve:${pending.token}`),
  ]) {
    const result = await action().done;
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Unsupported delivery workflow version/u);
    assert.deepEqual(readFileSync(reportPath), report);
    assert.equal(run.provider.arrivals.length, 2);
  }
  await changeVersion(file, original);
  assert.equal((await run.resume(runId).done).stdout, first.stdout);
  assert.equal(run.provider.arrivals.length, 2);
});
