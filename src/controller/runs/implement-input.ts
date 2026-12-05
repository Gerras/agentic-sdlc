import {
  fixtureExportBase,
  fixtureExportPath,
  fixtureZeroScenarioId,
  matchesExportFixture,
} from "../../adapters/fixture-implementer.js";
import type { ImplementInput } from "../../adapters/implement-role.js";
import type { RunRecord } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import type { ReadyIntakeTask } from "../intake/tasks.js";
import { canonicalScope, scopeContains } from "../policy/policy-paths.js";
import { digestGitBlob, readGitText } from "./git-reader.js";
import {
  BaseManifestKind,
  isGitProjectRoot,
  readGitTree,
  type TrackedInput,
} from "./manifest-base.js";
import { GitFileMode, TrackedChange, type WorkingInput } from "./manifest-files.js";
import { intakeObserverInput } from "./plan-entry.js";
import { verifiedManifest } from "./sealed-inputs.js";
import { readSealedTaskFile, taskDefinitionChanged } from "./sealed-task-file.js";
import { readTrackedChanges } from "./sealed-tracked-changes.js";

const gitObjectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** Confirms that applying the captured overlay would preserve the sealed tree in Git form. */
async function matchesSealedTree(
  project: string,
  tree: ReadonlyMap<string, TrackedInput>,
  changes: Iterable<WorkingInput>,
): Promise<boolean> {
  for (const change of changes) {
    const base = tree.get(change.path);
    if (
      change.change !== TrackedChange.Present ||
      change.gitDigest === undefined ||
      base?.mode !== change.mode ||
      (await digestGitBlob(project, base.object)) !== change.gitDigest
    ) {
      return false;
    }
  }
  return true;
}

/** Selects the single initial fixture task from the sealed plan and requirements. */
export function selectFixtureTask(
  run: RunRecord,
  inputs: Omit<ImplementInput, "source" | "feedback">,
): ReadyIntakeTask | undefined {
  if (!matchesExportFixture(inputs.scenarios)) {
    return undefined;
  }

  const { initialTaskIds } = intakeObserverInput(run).intake;
  const ready = new Set(initialTaskIds);
  const matched = inputs.plan.tasks.filter(
    (task) =>
      ready.has(task.id) &&
      task.scenarios.includes(fixtureZeroScenarioId) &&
      canonicalScope(task.writeScope, `Task ${task.id} writeScope`).some((path) =>
        scopeContains(path, fixtureExportPath),
      ),
  );
  return matched.length === 1 ? matched[0] : undefined;
}

/** Qualifies the deterministic fixture and reads its tracked blob from the sealed Git tree. */
export async function sealedImplementInput(
  run: RunRecord,
  inputs: Omit<ImplementInput, "source" | "feedback">,
): Promise<{ implementation: ImplementInput; task: ReadyIntakeTask } | undefined> {
  const { manifest } = verifiedManifest(run);
  const { base } = manifest;
  const task = selectFixtureTask(run, inputs);
  if (!isRecord(base) || base.kind !== BaseManifestKind.Git || task === undefined) {
    return undefined;
  }
  if (typeof base.tree !== "string" || !gitObjectId.test(base.tree)) {
    throw new Error("Invalid tree for the sealed Implement fixture base");
  }
  const { project } = run;
  if (!(await isGitProjectRoot(project))) {
    throw new Error("The sealed Implement fixture requires its original Git project");
  }

  // Hash without storing or filtering. The fixture only reads a blob with this known content.
  const expected = (
    await readGitText(project, ["hash-object", "--stdin"], fixtureExportBase)
  ).trim();
  const tree = new Map((await readGitTree(project, base.tree)).map((entry) => [entry.path, entry]));
  const file = tree.get(fixtureExportPath);
  if (file?.mode !== GitFileMode.Regular || file.object !== expected) {
    return undefined;
  }
  const source = await readGitText(project, ["cat-file", "blob", file.object]);
  if (source !== fixtureExportBase) {
    throw new Error("The Implement fixture blob does not match its pinned content");
  }
  const changes = readTrackedChanges(base.trackedChanges);
  const taskFile = readSealedTaskFile(run, base.taskFile, manifest.planningFiles);
  const taskEntry = tree.get(taskFile.path);
  if (
    taskEntry === undefined ||
    !(await matchesSealedTree(project, tree, changes.values())) ||
    (await taskDefinitionChanged(project, taskFile, taskEntry, taskEntry))
  ) {
    return undefined;
  }
  return { implementation: { ...inputs, source }, task };
}
