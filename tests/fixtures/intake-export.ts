import { change, stockSchema, writeFixture } from "./intake-cli.js";

export const exportBaseline = `# Export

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

export const exportDelta = `## ADDED Requirements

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

export function baseline(capability: string, requirement: string, scenario: string) {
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

export const zero = "export#Format%20zero/Stored%20zero";
export const blank = "export#Write%20blank/Missing%20quantity";
export const negative = "export#Preserve%20negative%20quantities/Negative%20quantity";
export const heading = "export#Escape%20headings/Comma%20in%20heading";
export const validation = "validation#Validate%20rows/Valid%20row";
export const correctedExportReturn = "return quantity === undefined ? String() : String(quantity);";

export const taskOne = {
  dependsOn: [],
  scenarios: [zero, negative],
  writeScope: ["src/export.ts"],
  checks: ["unit"],
};
export const taskTwo = {
  dependsOn: ["1.1"],
  scenarios: [blank, heading, validation],
  writeScope: ["src/export.ts", "tests/export.test.ts"],
  checks: ["unit"],
};

export function tasksDocument(mappings: unknown, firstChecked = true) {
  const tasks = `## Export tasks\n\n- [${firstChecked ? "x" : " "}] 1.1 Format numeric values\n- [ ] 1.2 Export the complete row\n`;
  if (mappings === undefined) {
    return tasks;
  }
  return `${tasks}\n\`\`\`harness-tasks\n${JSON.stringify(mappings, null, 2)}\n\`\`\`\n`;
}

export function seedExisting(specRoot: string, tasks: string) {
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
