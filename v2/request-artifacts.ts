import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IntakeStatus } from "../src/controller/intake/intake-status.js";
import { validateReadyChange } from "../src/controller/intake/openspec.js";
import { startIntake } from "../src/controller/intake/start.js";
import { taskMappingFence } from "../src/controller/intake/task-mapping.js";
import { digest } from "./candidate.js";
import type { RequestDraft } from "./request-draft.js";

/** Generates a proposed change in an isolated draft project. Nothing registers or runs a test. */
export async function draftArtifacts(project: string, draft: RequestDraft) {
  const { change, summary, steps, expected, risk, assumptions, evidence, when } = draft;
  const root = join(project, "openspec");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "config.yaml"), "schema: spec-driven\n", { flag: "wx" });
  const input = { project, specRoot: "openspec", change };
  await startIntake({ ...input, requirement: summary });
  const dir = join(root, "changes", change);
  const spec = join(dir, "specs", change);
  mkdirSync(spec, { recursive: true });
  const proposal = [
    "## Why",
    summary,
    "## What Changes",
    steps.map((step) => `- ${step}`).join("\n"),
    "## Capabilities",
    "### New Capabilities",
    `- ${change}`,
    "## Impact",
    draft.files.join(", "),
  ];
  const design = [
    "## Decisions",
    assumptions,
    "## Risks",
    risk,
    "## Evidence",
    evidence.join(", "),
  ];
  const requirement = [
    "## ADDED Requirements",
    "### Requirement: Expected behavior",
    `The application SHALL satisfy this outcome. ${expected}`,
    "#### Scenario: Regression",
    `- **WHEN** ${when}\n- **THEN** ${expected}`,
  ];
  for (const [path, lines] of new Map([
    [join(dir, "proposal.md"), proposal],
    [join(dir, "design.md"), design],
    [join(spec, "spec.md"), requirement],
    [join(dir, "tasks.md"), draftTasks(draft, [])],
  ])) {
    writeFileSync(path, `${lines.join("\n\n")}\n`, { flag: "wx" });
  }
  await validateReadyChange(root, change);
  const checked = await startIntake(input);
  if (
    checked.status !== IntakeStatus.PlanningRequired ||
    checked.tasks.length !== 1 ||
    checked.scenarios.length !== 1 ||
    checked.tasks[0]?.checks?.length !== 0
  ) {
    throw new Error("Expected a proposed change awaiting independent check registration");
  }
  return digest(dir);
}

/** Renders the same single task before and after registering its independently verified check. */
export function draftTasks(draft: RequestDraft, checks: string[]) {
  const { change, summary, regression } = draft;
  const mapping = {
    "1.1": {
      dependsOn: [],
      scenarios: [`${change}#Expected%20behavior/Regression`],
      writeScope: draft.files,
      checks,
    },
  };
  const fence = "```";
  return [
    "## Tasks",
    `- [ ] 1.1 ${summary}`,
    "## Proposed regression check",
    regression,
    ...(draft.probe
      ? [[`${fence}json`, JSON.stringify(draft.probe, null, 2), fence].join("\n")]
      : []),
    [fence + taskMappingFence, JSON.stringify(mapping, null, 2), fence].join("\n"),
  ];
}
