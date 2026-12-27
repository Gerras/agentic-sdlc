import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { startIntake } from "../src/controller/intake/start.js";
import {
  baseline,
  blank,
  exportBaseline,
  exportDelta,
  heading,
  seedExisting,
  taskOne,
  tasksDocument,
  taskTwo,
  validation,
  zero,
} from "./fixtures/intake-export.js";
import { change, createProject, snapshot, writeFixture } from "./fixtures/project.js";

test("intake surfaces the strict validation diagnostic for a draft acceptance scenario", async (context) => {
  const project = createProject(context);
  const root = join(project, "openspec");
  seedExisting(root, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false));
  writeFixture(root, {
    [`changes/${change}/specs/export/spec.md`]: exportDelta.replace(
      "- **WHEN** a stored quantity is zero\n- **THEN** the export renders it as `0`",
      "TODO write expected behavior.",
    ),
  });
  const before = snapshot(project);

  await assert.rejects(startIntake({ project, specRoot: "openspec", change }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /Stored zero/);
    assert.match(error.message, /WHEN\/GIVEN step/);
    assert.match(error.message, /THEN step/);

    return true;
  });
  assert.deepEqual(snapshot(project), before);
});

const implementationNotes = "validation#Validate%20rows/Implementation%20notes";
const validationWithNotes = `${baseline("Validation", "Validate rows", "Valid row")}
#### Implementation notes

Use the existing validation API.
`;

test("intake rejects a task mapped to prose in an untouched baseline spec", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const mappedTask = { ...taskTwo, scenarios: [implementationNotes] };
  seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": mappedTask }));
  writeFixture(specRoot, { "specs/validation/spec.md": validationWithNotes });
  const before = snapshot(project);

  await assert.rejects(startIntake({ project, specRoot: "openspec", change }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(
      error.message.includes(`Task 1.2 references unknown scenario "${implementationNotes}"`),
    );
    return true;
  });
  assert.deepEqual(snapshot(project), before);
});

test("start binds declared, unfenced scenarios to their own requirements", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const reviewNotes = "validation#Review%20rows/Implementation%20notes";
  const mappedTask = { ...taskTwo, scenarios: [validation, implementationNotes, reviewNotes] };
  seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": mappedTask }));
  writeFixture(specRoot, {
    "specs/validation/spec.md": `${validationWithNotes}
\`\`\`markdown
#### Scenario: Example only

- **WHEN** an example is read
- **THEN** it stays an example
\`\`\`

#### Scenario: Implementation notes ####

- **WHEN** validation runs
- **THEN** it records its notes

### Requirement: Review rows

The application SHALL review the validation notes.

##### Scenario: Heading at the wrong level

This is a detail about the requirement.

#### scenario: Implementation notes

- **WHEN** review runs
- **THEN** it reads the validation notes
`,
  });

  const output = await startIntake({ project, specRoot: "openspec", change });

  assert.partialDeepStrictEqual(output, { status: "ready" });

  const scenarios = output.scenarios
    .map(({ id, text }) => [id, text] as const)
    .filter(([id]) => id.startsWith("validation#"));
  assert.deepEqual(
    scenarios.map(([id]) => id),
    [validation, implementationNotes, reviewNotes],
  );
  const texts = new Map(scenarios);
  assert.match(texts.get(implementationNotes) ?? "", /it records its notes/);
  assert.match(texts.get(reviewNotes) ?? "", /it reads the validation notes/);
});

const validationMissingOutcome = baseline("Validation", "Validate rows", "Valid row").replace(
  "- **THEN** its existing behavior is preserved",
  "```markdown\n- **THEN** its existing behavior is preserved\n```",
);
const exportMissingTrigger = exportBaseline.replace(
  "- **WHEN** the stored quantity is missing",
  "The stored quantity may be missing.",
);

for (const { name, path, spec, id, missing } of [
  {
    name: "an untouched capability",
    path: "specs/validation/spec.md",
    spec: validationMissingOutcome,
    id: validation,
    missing: "a THEN step",
  },
  {
    name: "a capability changed by a different requirement's delta",
    path: "specs/export/spec.md",
    spec: exportMissingTrigger,
    id: blank,
    missing: "a WHEN/GIVEN step",
  },
]) {
  test(`start requires steps in a task-mapped scenario from ${name}`, async (context) => {
    const project = createProject(context);
    const specRoot = join(project, "openspec");
    seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }));
    writeFixture(specRoot, { [path]: spec });
    const before = snapshot(project);

    await assert.rejects(
      startIntake({ project, specRoot: "openspec", change }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(
          error.message.includes(`Task 1.2 references scenario "${id}" missing ${missing}`),
        );
        return true;
      },
    );
    assert.deepEqual(snapshot(project), before);
  });
}

test("start proceeds when a retained baseline scenario without steps has no task mapping", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const mappedTask = { ...taskTwo, scenarios: [heading, validation] };
  seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": mappedTask }));
  writeFixture(specRoot, { "specs/export/spec.md": exportMissingTrigger });

  const output = await startIntake({ project, specRoot: "openspec", change });

  assert.partialDeepStrictEqual(output, { status: "ready" });

  assert.ok(new Map(output.scenarios.map(({ id, text }) => [id, text] as const)).has(blank));
});

test("start leaves a partial plan editable when a mapped baseline scenario lacks steps", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const mappedTask = { ...taskOne, scenarios: [zero, validation] };
  seedExisting(specRoot, tasksDocument({ "1.1": mappedTask }, false));
  writeFixture(specRoot, { "specs/validation/spec.md": validationMissingOutcome });
  const before = snapshot(project);

  const output = await startIntake({ project, specRoot: "openspec", change });

  assert.partialDeepStrictEqual(output, { status: "planning_required", initialTaskIds: [] });
  assert.deepEqual(snapshot(project), before);
});
