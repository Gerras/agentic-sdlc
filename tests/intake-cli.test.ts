import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const exec = promisify(execFile);
const change = "fix-export";
const stockSchema = "schema: spec-driven\n";

const exportBaseline = `# Export

## Purpose

Render stored values in exported rows.

## Requirements

### Requirement: Format zero

The export SHALL use its default zero formatter.

#### Scenario: Stored zero

- **WHEN** a stored quantity is zero
- **THEN** the export renders it as \`0.00\`

### Requirement: Write blank

The export SHALL preserve missing values.

#### Scenario: Missing quantity

- **WHEN** the stored quantity is missing
- **THEN** the export leaves the cell blank

### Requirement: Format negative quantities

The export SHALL retain the sign of negative values.

#### Scenario: Negative quantity

- **WHEN** a stored quantity is negative
- **THEN** the export includes the minus sign

### Requirement: Write a debug footer

The export SHALL include a debug footer.

#### Scenario: Export footer

- **WHEN** an export finishes
- **THEN** it includes a debug footer
`;

const exportDelta = `## ADDED Requirements

### Requirement: Escape headings

The export SHALL escape cells in the header row.

#### Scenario: Comma in heading

- **WHEN** a heading contains a comma
- **THEN** the export quotes the heading

## MODIFIED Requirements

### Requirement: Format zero

The export SHALL render stored zero as a plain zero.

#### Scenario: Stored zero

- **WHEN** a stored quantity is zero
- **THEN** the export renders it as \`0\`

## REMOVED Requirements

### Requirement: Write a debug footer

**Reason**: The footer is internal debugging data.
**Migration**: Read debugging output from logs.

## RENAMED Requirements

- FROM: \`### Requirement: Format negative quantities\`
- TO: \`### Requirement: Preserve negative quantities\`
`;

function baseline(capability: string, requirement: string, scenario: string) {
  return `# ${capability}

## Purpose

Define behavior for ${capability}.

## Requirements

### Requirement: ${requirement}

The application SHALL preserve this behavior.

#### Scenario: ${scenario}

- **WHEN** the capability is invoked
- **THEN** its existing behavior is preserved
`;
}

const zero = "export#Format%20zero/Stored%20zero";
const blank = "export#Write%20blank/Missing%20quantity";
const negative = "export#Preserve%20negative%20quantities/Negative%20quantity";
const heading = "export#Escape%20headings/Comma%20in%20heading";
const validation = "validation#Validate%20rows/Valid%20row";

const taskOne = {
  dependsOn: [],
  scenarios: [zero, negative],
  writeScope: ["src/export.ts"],
  checks: ["unit"],
};
const taskTwo = {
  dependsOn: ["1.1"],
  scenarios: [blank, heading, validation],
  writeScope: ["src/export.ts", "tests/export.test.ts"],
  checks: ["unit"],
};

function tasksDocument(mappings: unknown, firstChecked = true) {
  const tasks = `## Export tasks\n\n- [${firstChecked ? "x" : " "}] 1.1 Format numeric values\n- [ ] 1.2 Export the complete row\n`;
  if (mappings === undefined) return tasks;
  return `${tasks}\n\`\`\`harness-tasks\n${JSON.stringify(mappings, null, 2)}\n\`\`\`\n`;
}

function createProject(context: TestContext) {
  const fixture = mkdtempSync(join(tmpdir(), "agentic-sdlc-intake-"));
  context.after(() => rmSync(fixture, { recursive: true, force: true }));
  const project = join(fixture, "project with spaces");
  mkdirSync(project);
  return realpathSync(project);
}

function writeFixture(root: string, files: Readonly<Record<string, string>>) {
  for (const [path, content] of Object.entries(files)) {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  }
}

function seedExisting(specRoot: string, tasks: string) {
  writeFixture(specRoot, {
    "config.yaml": stockSchema,
    "harness.json": '{"checks":["unit"]}\n',
    "specs/export/spec.md": exportBaseline,
    "specs/validation/spec.md": baseline("Validation", "Validate rows", "Valid row"),
    "specs/unrelated/spec.md": baseline("Unrelated", "Leave alone", "Unrelated behavior"),
    [`changes/${change}/.openspec.yaml`]: stockSchema,
    [`changes/${change}/proposal.md`]: `## Why

Retain the meaning of stored values in the export.

## What Changes

- Format stored zero and escape headings.

## Capabilities

### Modified Capabilities

- \`export\`: Adjust export formatting.

## Impact

Export formatting changes along with its acceptance criteria.
`,
    [`changes/${change}/design.md`]: "## Decisions\n\nKeep the existing row formatter.\n",
    [`changes/${change}/tasks.md`]: tasks,
    [`changes/${change}/specs/export/spec.md`]: exportDelta,
  });
}

function snapshot(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return {
        path: relative(root, path),
        contents: entry.isFile() ? readFileSync(path) : null,
      };
    })
    .sort((left, right) => left.path.localeCompare(right.path));
}

function startCommand(project: string, args: string[], selectedChange = change) {
  return [
    process.execPath,
    [cli, "start", "--project", project, "--change", selectedChange, ...args],
    { cwd: dirname(project), encoding: "utf8", timeout: 30_000 },
  ] as const;
}

function start(project: string, args: string[] = [], selectedChange = change) {
  const result = spawnSync(...startCommand(project, args, selectedChange));
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function parseReport(stdout: string) {
  const output: unknown = JSON.parse(stdout);
  assert.ok(output && typeof output === "object");
  return output;
}

function report(result: ReturnType<typeof start>) {
  assert.equal(result.status, 0, result.stderr);
  return parseReport(result.stdout);
}

function readScenario(value: unknown) {
  assert.ok(value && typeof value === "object");
  assert.ok("id" in value && typeof value.id === "string");
  assert.ok("text" in value && typeof value.text === "string");
  return [value.id, value.text] as const;
}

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
    assert.deepEqual(snapshot(project), before);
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
  assert.deepEqual(snapshot(project), before);
});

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
  assert.deepEqual(snapshot(project), before);
});

test("intake surfaces the strict validation diagnostic for a draft acceptance scenario", (context) => {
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

  const result = start(project);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Stored zero/);
  assert.match(result.stderr, /WHEN\/GIVEN step/);
  assert.match(result.stderr, /THEN step/);
  assert.equal(result.stdout, "");
  assert.deepEqual(snapshot(project), before);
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
    snapshot(project),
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
    for (const diagnostic of diagnostics) assert.match(result.stderr, diagnostic);
    assert.deepEqual(snapshot(project), before);
  });
}

const implementationNotes = "validation#Validate%20rows/Implementation%20notes";
const validationWithNotes = `${baseline("Validation", "Validate rows", "Valid row")}
#### Implementation notes

Use the existing validation API.
`;

test("start rejects a task mapped to prose in an untouched baseline spec", (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const mappedTask = { ...taskTwo, scenarios: [implementationNotes] };
  seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": mappedTask }));
  writeFixture(specRoot, { "specs/validation/spec.md": validationWithNotes });
  const before = snapshot(project);

  const result = start(project);

  assert.notEqual(result.status, 0);
  assert.ok(
    result.stderr.includes(`Task 1.2 references unknown scenario "${implementationNotes}"`),
  );
  assert.deepEqual(snapshot(project), before);
});

test("start binds declared, unfenced scenarios to their own requirements", (context) => {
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

  const output = report(start(project));

  assert.partialDeepStrictEqual(output, { status: "ready" });
  assert.ok("scenarios" in output && Array.isArray(output.scenarios));
  const scenarios = output.scenarios
    .map(readScenario)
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
  test(`start requires steps in a task-mapped scenario from ${name}`, (context) => {
    const project = createProject(context);
    const specRoot = join(project, "openspec");
    seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": taskTwo }));
    writeFixture(specRoot, { [path]: spec });
    const before = snapshot(project);

    const result = start(project);

    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(`Task 1.2 references scenario "${id}" missing ${missing}`));
    assert.deepEqual(snapshot(project), before);
  });
}

test("start proceeds when a retained baseline scenario without steps has no task mapping", (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const mappedTask = { ...taskTwo, scenarios: [heading, validation] };
  seedExisting(specRoot, tasksDocument({ "1.1": taskOne, "1.2": mappedTask }));
  writeFixture(specRoot, { "specs/export/spec.md": exportMissingTrigger });

  const output = report(start(project));

  assert.partialDeepStrictEqual(output, { status: "ready" });
  assert.ok("scenarios" in output && Array.isArray(output.scenarios));
  assert.ok(new Map(output.scenarios.map(readScenario)).has(blank));
});

test("start leaves a partial plan editable when a mapped baseline scenario lacks steps", (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const mappedTask = { ...taskOne, scenarios: [zero, validation] };
  seedExisting(specRoot, tasksDocument({ "1.1": mappedTask }, false));
  writeFixture(specRoot, { "specs/validation/spec.md": validationMissingOutcome });
  const before = snapshot(project);

  const output = report(start(project));

  assert.partialDeepStrictEqual(output, { status: "planning_required", initialTaskIds: [] });
  assert.deepEqual(snapshot(project), before);
});
