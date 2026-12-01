import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  change,
  createProject,
  report,
  snapshot,
  snapshotAfterStart,
  start,
  writeFixture,
} from "./fixtures/intake-cli.js";
import {
  blank,
  exportDelta,
  heading,
  seedExisting,
  taskOne,
  tasksDocument,
  taskTwo,
  validation,
} from "./fixtures/intake-export.js";

test("a mapped checkbox hidden in a comment cannot enter the initial task list", (context) => {
  const project = createProject(context);
  const root = join(project, "openspec");
  seedExisting(
    root,
    [
      "<!-- Deferred work",
      "- [ ] 1.1 Format numeric values",
      "-->",
      "```harness-tasks",
      JSON.stringify({ "1.1": taskOne }),
      "```",
    ].join("\n"),
  );
  const output = report(start(project));
  assert.partialDeepStrictEqual(output, { status: "planning_required" });
  assert.ok("tasks" in output && "initialTaskIds" in output);
  assert.deepEqual(output.tasks, []);
  assert.deepEqual(output.initialTaskIds, []);
  assert.ok("planning" in output && Array.isArray(output.planning));
  assert.ok(
    output.planning.some((entry: unknown) => typeof entry === "string" && entry.includes("1.1")),
  );
});

test("empty proposal and whitespace-only design keep an otherwise ready task in planning", (context) => {
  const project = createProject(context);
  const root = join(project, "openspec");
  seedExisting(root, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false));
  writeFixture(root, {
    [`changes/${change}/proposal.md`]: "",
    [`changes/${change}/design.md`]: " \t\r\n",
  });
  const before = snapshot(project);

  const output = report(start(project));

  assert.partialDeepStrictEqual(output, { status: "planning_required" });
  assert.ok("initialTaskIds" in output);
  assert.deepEqual(output.initialTaskIds, []);
  assert.ok("planning" in output && Array.isArray(output.planning));
  assert.deepEqual(output.planning.toSorted(), [
    "Complete the OpenSpec design artifact",
    "Complete the OpenSpec proposal artifact",
  ]);
  assert.deepEqual(snapshotAfterStart(project, output), before);
});

test("start pauses an existing change whose tasks lack execution mappings", (context) => {
  const project = createProject(context);
  seedExisting(join(project, "openspec"), tasksDocument(undefined, false));
  const before = snapshot(project);

  const output = report(start(project));

  assert.partialDeepStrictEqual(output, { status: "planning_required", change });
  assert.ok("initialTaskIds" in output);
  assert.deepEqual(output.initialTaskIds, []);
  assert.ok("planning" in output && Array.isArray(output.planning));
  const planning = output.planning;
  for (const id of ["1.1", "1.2"]) {
    assert.ok(
      planning.some(
        (entry: unknown) =>
          typeof entry === "string" &&
          entry.startsWith(`Task ${id} `) &&
          entry.includes("harness-tasks"),
      ),
      `planning must identify the missing execution mapping for ${id}`,
    );
  }
  assert.deepEqual(
    snapshotAfterStart(project, output),
    before,
    "intake must preserve the author’s task descriptions",
  );
});

test("start pauses a partial change that refers to a scenario awaiting its spec artifact", (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const plannedTask = { ...taskOne, scenarios: [heading] };
  const retainedTask = { ...taskTwo, scenarios: [blank, validation] };
  seedExisting(specRoot, tasksDocument({ "1.1": plannedTask, "1.2": retainedTask }, false));
  unlinkSync(join(specRoot, "changes", change, "specs", "export", "spec.md"));
  const before = snapshot(project);

  const output = report(start(project));

  assert.partialDeepStrictEqual(output, { status: "planning_required", change });
  assert.ok("initialTaskIds" in output);
  assert.deepEqual(output.initialTaskIds, []);
  assert.ok("planning" in output && Array.isArray(output.planning));
  assert.ok(
    output.planning.some(
      (entry: unknown) => typeof entry === "string" && /specs artifact/.test(entry),
    ),
  );
  assert.deepEqual(snapshotAfterStart(project, output), before);
});

test("intake rejects a misplaced delta before declaring a fully mapped plan ready", (context) => {
  const project = createProject(context);
  const root = join(project, "openspec");
  seedExisting(root, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }));
  writeFixture(root, { [`changes/${change}/specs/misplaced.md`]: exportDelta });
  const before = snapshot(project);
  const result = start(project);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /misplaced\.md/);
  assert.deepEqual(snapshot(project), before);
});

for (const { name, first, second, diagnostics } of [
  {
    name: "an unknown prerequisite",
    first: taskOne,
    second: { ...taskTwo, dependsOn: ["9.9"] },
    diagnostics: [/1\.2/, /9\.9/],
  },
  {
    name: "an unknown named check",
    first: taskOne,
    second: { ...taskTwo, checks: ["unknown-check"] },
    diagnostics: [/1\.2/, /unknown-check/],
  },
  {
    name: "a dependency cycle",
    first: { ...taskOne, dependsOn: ["1.2"] },
    second: taskTwo,
    diagnostics: [/1\.1/, /1\.2/, /cycl/i],
  },
  {
    name: "a removed scenario reference",
    first: taskOne,
    second: { ...taskTwo, scenarios: ["export#Write%20a%20debug%20footer/Export%20footer"] },
    diagnostics: [/1\.2/, /Export%20footer/],
  },
]) {
  test(`start rejects ${name} and identifies the offending task reference`, (context) => {
    const project = createProject(context);
    seedExisting(join(project, "openspec"), tasksDocument({ "1.1": first, "1.2": second }));
    const before = snapshot(project);

    const result = start(project);

    assert.notEqual(result.status, 0);
    for (const diagnostic of diagnostics) {
      assert.match(result.stderr, diagnostic);
    }
    assert.deepEqual(snapshot(project), before);
  });
}
