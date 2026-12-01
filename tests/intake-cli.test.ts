import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  change,
  createProject,
  parseReport,
  readScenario,
  report,
  snapshot,
  snapshotAfterStart,
  start,
  startCommand,
  stockSchema,
  writeFixture,
} from "./fixtures/intake-cli.js";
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

const exec = promisify(execFile);

test("start creates a stock OpenSpec change and preserves it on duplicate creation", (context) => {
  const project = createProject(context);
  const specRoot = join(project, "engineering", "openspec");
  writeFixture(specRoot, { "config.yaml": stockSchema });
  const requirement = "Stored zero is `0` and a missing value is blank.\nKeep that distinction.";

  const output = report(start(project, ["--spec-root", specRoot, "--requirement", requirement]));

  assert.partialDeepStrictEqual(output, { status: "planning_required", project, specRoot, change });
  const changeRoot = join(specRoot, "changes", change);
  assert.match(readFileSync(join(changeRoot, ".openspec.yaml"), "utf8"), /^schema: spec-driven$/m);
  assert.ok(readFileSync(join(changeRoot, "README.md"), "utf8").includes(requirement));

  const before = snapshot(project);
  const duplicate = start(project, [
    "--spec-root",
    specRoot,
    "--requirement",
    "Overwrite the plan.",
  ]);

  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /fix-export/);
  assert.deepEqual(snapshot(project), before);
});

test("simultaneous starts publish only the winning OpenSpec change", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  writeFixture(specRoot, { "config.yaml": stockSchema });
  const firstRequirement = "The first request should render stored zero as zero.";
  const secondRequirement = "The second request should render missing values as blank.";

  const [first, second] = await Promise.allSettled([
    exec(...startCommand(project, ["--requirement", firstRequirement])),
    exec(...startCommand(project, ["--requirement", secondRequirement])),
  ]);

  assert.notEqual(first.status, second.status, "exactly one start should succeed");
  const winner = first.status === "fulfilled" ? first : second;
  const loser = first.status === "rejected" ? first : second;
  assert.equal(winner.status, "fulfilled");
  assert.equal(loser.status, "rejected");
  assert.partialDeepStrictEqual(parseReport(winner.value.stdout), {
    status: "planning_required",
    change,
  });
  const failure: unknown = loser.reason;
  assert.ok(failure instanceof Error && "code" in failure && typeof failure.code === "number");
  assert.notEqual(failure.code, 0);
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

test("start refuses an OpenSpec root outside the selected project", (context) => {
  const project = createProject(context);
  const fixture = dirname(project);
  const externalRoot = join(fixture, "other-project", "openspec");
  writeFixture(externalRoot, { "config.yaml": stockSchema });
  const before = snapshot(fixture);

  const result = start(project, ["--spec-root", externalRoot, "--requirement", "Write a change."]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /outside the selected root/);
  assert.deepEqual(snapshot(fixture), before);
});

test("start rejects a project-local schema that shadows stock spec-driven before creation", (context) => {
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

  const result = start(project, ["--requirement", "Write a change using the built-in schema."]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /spec-driven/);
  assert.deepEqual(snapshot(project), before);
});

for (const { name, specRootPath, args, firstChecked, initialTaskIds } of [
  {
    name: "the project root",
    specRootPath: "openspec",
    args: [],
    firstChecked: true,
    initialTaskIds: [],
  },
  {
    name: "a nested root",
    specRootPath: "engineering/standards/openspec",
    args: ["--spec-root", "engineering/standards/openspec"],
    firstChecked: false,
    initialTaskIds: ["1.1"],
  },
]) {
  test(`start reads effective scenarios and preserves existing artifacts at ${name}`, (context) => {
    const project = createProject(context);
    const specRoot = join(project, specRootPath);
    seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, firstChecked));
    if (args.length > 0) {
      writeFixture(join(project, "openspec"), {
        "config.yaml": stockSchema,
        [`changes/${change}/proposal.md`]: "A different plan in the default root.\n",
      });
    }
    const before = snapshot(project);

    const output = report(start(project, args));

    assert.partialDeepStrictEqual(output, { status: "ready", project, specRoot, change });
    assert.ok("initialTaskIds" in output);
    assert.deepEqual(output.initialTaskIds, initialTaskIds);
    assert.ok("scenarios" in output && Array.isArray(output.scenarios));
    const scenarios = new Map(output.scenarios.map(readScenario));
    assert.equal(output.scenarios.length, 5);
    assert.deepEqual(
      [...scenarios.keys()].sort(),
      [zero, blank, negative, heading, validation].sort(),
    );
    assert.match(scenarios.get(zero) ?? "", /export renders it as `0`/);
    assert.match(scenarios.get(blank) ?? "", /export leaves the cell blank/);
    assert.match(scenarios.get(negative) ?? "", /export includes the minus sign/);
    assert.ok("tasks" in output && Array.isArray(output.tasks));
    assert.equal(output.tasks.length, 2);
    assert.partialDeepStrictEqual(output.tasks, [
      { id: "1.1", checked: firstChecked, ...taskOne },
      { id: "1.2", checked: false, ...taskTwo },
    ]);
    assert.deepEqual(snapshotAfterStart(project, output), before);
  });
}

test("start reads an active change with a legacy name", (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }));
  const legacyChange = "Legacy_Export";
  renameSync(join(specRoot, "changes", change), join(specRoot, "changes", legacyChange));
  const before = snapshot(project);

  const output = report(start(project, [], legacyChange));

  assert.partialDeepStrictEqual(output, {
    status: "ready",
    project,
    specRoot,
    change: legacyChange,
  });
  assert.deepEqual(snapshotAfterStart(project, output), before);
});
