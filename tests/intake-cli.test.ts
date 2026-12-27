import assert from "node:assert/strict";

import { readdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { startIntake } from "../src/controller/intake/start.js";
import {
  blank,
  heading,
  negative,
  seedExisting,
  taskOne,
  tasksDocument,
  taskTwo,
  validation,
  zero,
} from "./fixtures/intake-export.js";
import { change, createProject, snapshot, stockSchema, writeFixture } from "./fixtures/project.js";

test("start creates a stock OpenSpec change and preserves it on duplicate creation", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "engineering", "openspec");
  writeFixture(specRoot, { "config.yaml": stockSchema });
  const requirement = "Stored zero is `0` and a missing value is blank.\nKeep that distinction.";

  const output = await startIntake({ project, specRoot, change, requirement });

  assert.partialDeepStrictEqual(output, { status: "planning_required", project, specRoot, change });
  const changeRoot = join(specRoot, "changes", change);
  assert.match(readFileSync(join(changeRoot, ".openspec.yaml"), "utf8"), /^schema: spec-driven$/m);
  assert.ok(readFileSync(join(changeRoot, "README.md"), "utf8").includes(requirement));

  const before = snapshot(project);
  await assert.rejects(
    startIntake({ project, specRoot, change, requirement: "Overwrite the plan." }),
    /fix-export/,
  );
  assert.deepEqual(snapshot(project), before);
});

test("simultaneous starts publish only the winning OpenSpec change", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  writeFixture(specRoot, { "config.yaml": stockSchema });
  const firstRequirement = "The first request should render stored zero as zero.";
  const secondRequirement = "The second request should render missing values as blank.";

  const [first, second] = await Promise.allSettled([
    startIntake({ project, specRoot, change, requirement: firstRequirement }),
    startIntake({ project, specRoot, change, requirement: secondRequirement }),
  ]);

  assert.notEqual(first.status, second.status, "exactly one start should succeed");
  const winner = first.status === "fulfilled" ? first : second;
  const loser = first.status === "rejected" ? first : second;
  assert.equal(winner.status, "fulfilled");
  assert.equal(loser.status, "rejected");
  assert.partialDeepStrictEqual(winner.value, {
    status: "planning_required",
    change,
  });
  assert.ok(loser.reason instanceof Error);
  const [winningRequirement, losingRequirement] =
    first.status === "fulfilled"
      ? [firstRequirement, secondRequirement]
      : [secondRequirement, firstRequirement];
  const changes = join(specRoot, "changes");
  assert.deepEqual(readdirSync(changes), [change]);
  const readme = readFileSync(join(changes, change, "README.md"), "utf8");
  assert.ok(readme.includes(winningRequirement));
  assert.ok(!readme.includes(losingRequirement));
});

test("start refuses an OpenSpec root outside the selected project", async (context) => {
  const project = createProject(context);
  const fixture = dirname(project);
  const externalRoot = join(fixture, "other-project", "openspec");
  writeFixture(externalRoot, { "config.yaml": stockSchema });
  const before = snapshot(fixture);

  await assert.rejects(
    startIntake({ project, specRoot: externalRoot, change, requirement: "Write a change." }),
    /outside the selected root/,
  );
  assert.deepEqual(snapshot(fixture), before);
});

test("intake rejects a project-local schema that shadows stock spec-driven before creation", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const pinnedSchema = new URL(
    "../schemas/spec-driven/schema.yaml",
    import.meta.resolve("@fission-ai/openspec"),
  );
  writeFixture(specRoot, {
    "config.yaml": stockSchema,
    "schemas/spec-driven/schema.yaml": readFileSync(pinnedSchema, "utf8"),
  });
  const before = snapshot(project);

  await assert.rejects(
    startIntake({
      project,
      specRoot: "openspec",
      change,
      requirement: "Write a change using the built-in schema.",
    }),
    /spec-driven/,
  );
  assert.deepEqual(snapshot(project), before);
});

for (const { name, specRootPath, firstChecked, initialTaskIds } of [
  {
    name: "the project root",
    specRootPath: "openspec",
    firstChecked: true,
    initialTaskIds: [],
  },
  {
    name: "a nested root",
    specRootPath: "engineering/standards/openspec",
    firstChecked: false,
    initialTaskIds: ["1.1"],
  },
]) {
  test(`intake reads effective scenarios and preserves existing artifacts at ${name}`, async (context) => {
    const project = createProject(context);
    const specRoot = join(project, specRootPath);
    seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, firstChecked));
    if (specRootPath !== "openspec") {
      writeFixture(join(project, "openspec"), {
        "config.yaml": stockSchema,
        [`changes/${change}/proposal.md`]: "A different plan in the default root.\n",
      });
    }
    const before = snapshot(project);

    const output = await startIntake({ project, specRoot: specRootPath, change });

    assert.partialDeepStrictEqual(output, { status: "ready", project, specRoot, change });

    assert.deepEqual(output.initialTaskIds, initialTaskIds);

    const scenarios = new Map(output.scenarios.map(({ id, text }) => [id, text] as const));
    assert.equal(output.scenarios.length, 5);
    assert.deepEqual(
      [...scenarios.keys()].sort(),
      [zero, blank, negative, heading, validation].sort(),
    );
    assert.match(scenarios.get(zero) ?? "", /export renders it as `0`/);
    assert.match(scenarios.get(blank) ?? "", /export leaves the cell blank/);
    assert.match(scenarios.get(negative) ?? "", /export includes the minus sign/);

    assert.equal(output.tasks.length, 2);
    assert.partialDeepStrictEqual(output.tasks, [
      { id: "1.1", checked: firstChecked, ...taskOne },
      { id: "1.2", checked: false, ...taskTwo },
    ]);
    assert.deepEqual(snapshot(project), before);
  });
}

test("intake reads an active change with a legacy name", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }));
  const legacyChange = "Legacy_Export";
  renameSync(join(specRoot, "changes", change), join(specRoot, "changes", legacyChange));
  const before = snapshot(project);

  const output = await startIntake({ project, specRoot, change: legacyChange });

  assert.partialDeepStrictEqual(output, {
    status: "ready",
    project,
    specRoot,
    change: legacyChange,
  });
  assert.deepEqual(snapshot(project), before);
});
