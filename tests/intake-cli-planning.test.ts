import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startIntake } from "../src/controller/intake/start.js";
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
import { change, createProject, snapshot, writeFixture } from "./fixtures/project.js";

test("a mapped checkbox hidden in a comment cannot enter the initial task list", async (context) => {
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
  const output = await startIntake({ project, specRoot: "openspec", change });
  assert.partialDeepStrictEqual(output, { status: "planning_required" });

  assert.deepEqual(output.tasks, []);
  assert.deepEqual(output.initialTaskIds, []);

  assert.ok(output.planning.some((entry) => entry.includes("1.1")));
});

test("empty proposal and whitespace-only design keep an otherwise ready task in planning", async (context) => {
  const project = createProject(context);
  const root = join(project, "openspec");
  seedExisting(root, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false));
  writeFixture(root, {
    [`changes/${change}/proposal.md`]: "",
    [`changes/${change}/design.md`]: " \t\r\n",
  });
  const before = snapshot(project);

  const output = await startIntake({ project, specRoot: "openspec", change });

  assert.partialDeepStrictEqual(output, { status: "planning_required" });

  assert.deepEqual(output.initialTaskIds, []);

  assert.deepEqual(output.planning.toSorted(), [
    "Complete the OpenSpec design artifact",
    "Complete the OpenSpec proposal artifact",
  ]);
  assert.deepEqual(snapshot(project), before);
});

test("start pauses an existing change whose tasks lack execution mappings", async (context) => {
  const project = createProject(context);
  seedExisting(join(project, "openspec"), tasksDocument(undefined, false));
  const before = snapshot(project);

  const output = await startIntake({ project, specRoot: "openspec", change });

  assert.partialDeepStrictEqual(output, { status: "planning_required", change });

  assert.deepEqual(output.initialTaskIds, []);

  const planning = output.planning;
  for (const id of ["1.1", "1.2"]) {
    assert.ok(
      planning.some((entry) => entry.startsWith(`Task ${id} `) && entry.includes("harness-tasks")),
      `planning must identify the missing execution mapping for ${id}`,
    );
  }
  assert.deepEqual(
    snapshot(project),
    before,
    "intake must preserve the author’s task descriptions",
  );
});

test("start pauses a partial change that refers to a scenario awaiting its spec artifact", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const plannedTask = { ...taskOne, scenarios: [heading] };
  const retainedTask = { ...taskTwo, scenarios: [blank, validation] };
  seedExisting(specRoot, tasksDocument({ "1.1": plannedTask, "1.2": retainedTask }, false));
  unlinkSync(join(specRoot, "changes", change, "specs", "export", "spec.md"));
  const before = snapshot(project);

  const output = await startIntake({ project, specRoot: "openspec", change });

  assert.partialDeepStrictEqual(output, { status: "planning_required", change });

  assert.deepEqual(output.initialTaskIds, []);

  assert.ok(output.planning.some((entry) => /specs artifact/.test(entry)));
  assert.deepEqual(snapshot(project), before);
});

test("intake rejects a misplaced delta before declaring a fully mapped plan ready", async (context) => {
  const project = createProject(context);
  const root = join(project, "openspec");
  seedExisting(root, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }));
  writeFixture(root, { [`changes/${change}/specs/misplaced.md`]: exportDelta });
  const before = snapshot(project);
  await assert.rejects(startIntake({ project, specRoot: "openspec", change }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /misplaced\.md/);
    return true;
  });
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
  test(`intake rejects ${name} and identifies the offending task reference`, async (context) => {
    const project = createProject(context);
    seedExisting(join(project, "openspec"), tasksDocument({ "1.1": first, "1.2": second }));
    const before = snapshot(project);

    await assert.rejects(
      startIntake({ project, specRoot: "openspec", change }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        for (const diagnostic of diagnostics) {
          assert.match(error.message, diagnostic);
        }
        return true;
      },
    );
    assert.deepEqual(snapshot(project), before);
  });
}
