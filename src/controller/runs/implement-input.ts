import {
  fixtureExportBase,
  fixtureExportPath,
  fixtureZeroScenarioId,
  matchesExportFixture,
} from "../../adapters/fixture-implementer.js";
import type { ImplementInput } from "../../adapters/implement-role.js";
import type { RunRecord } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import { canonicalScope, scopeContains } from "../policy/policy-paths.js";
import { readGitText } from "./git-reader.js";
import { BaseManifestKind, isGitProjectRoot, readGitTree } from "./manifest-base.js";
import { GitFileMode } from "./manifest-files.js";
import { intakeObserverInput } from "./plan-entry.js";
import { verifiedManifest } from "./sealed-inputs.js";

const gitObjectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** Qualifies the deterministic fixture and reads its tracked blob from the sealed Git tree. */
export async function sealedImplementInput(
  run: RunRecord,
  inputs: Omit<ImplementInput, "source">,
): Promise<ImplementInput | undefined> {
  const { manifest } = verifiedManifest(run);
  const { base } = manifest;
  if (
    !isRecord(base) ||
    base.kind !== BaseManifestKind.Git ||
    !Array.isArray(base.trackedChanges) ||
    base.trackedChanges.length > 0 ||
    !matchesExportFixture(inputs.scenarios)
  ) {
    return undefined;
  }

  const { initialTaskIds } = intakeObserverInput(run).intake;
  const task = inputs.plan.tasks.find(({ id }) => id === initialTaskIds[0]);
  if (
    initialTaskIds.length !== 1 ||
    task === undefined ||
    !task.scenarios.includes(fixtureZeroScenarioId) ||
    !canonicalScope(task.writeScope, `Task ${task.id} writeScope`).some((path) =>
      scopeContains(path, fixtureExportPath),
    )
  ) {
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
  const file = (await readGitTree(project, base.tree)).find(
    ({ path }) => path === fixtureExportPath,
  );
  if (file?.mode !== GitFileMode.Regular || file.object !== expected) {
    return undefined;
  }
  const source = await readGitText(project, ["cat-file", "blob", file.object]);
  if (source !== fixtureExportBase) {
    throw new Error("The Implement fixture blob does not match its pinned content");
  }
  return { ...inputs, source };
}
