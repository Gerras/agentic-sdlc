import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requirementsIdentity } from "./bindings.js";
import { requireWorkspaceDigest } from "./candidate.js";
import type { NamedCheck } from "./check.js";
import { discoveryFiles } from "./discovery.js";
import type { approvedDelivery } from "./draft-intake.js";
import { stageProbe } from "./draft-probe.js";
import { draftTasks } from "./request-artifacts.js";
import type { RequestDraft } from "./request-draft.js";
import { requiresArchitecture } from "./risk.js";
import { selectedTask } from "./task-view.js";

/** Resolves eligibility before the decision and again on the separately checked-out delivery. */
export async function registeredTask(
  input: {
    root: string;
    directory: string;
    specRoot: string;
    base: string;
    path: string;
    seal: string;
  },
  draft: RequestDraft,
  check: NamedCheck,
) {
  const { root, directory, specRoot, base, path, seal } = input;
  const { change } = draft;
  const rootSpec = join(root, specRoot);
  const allowed = discoveryFiles(root, base, specRoot);
  if (
    [...draft.files, ...draft.evidence].some((file) => !allowed.includes(file)) ||
    existsSync(join(rootSpec, "harness.json")) ||
    existsSync(join(rootSpec, "changes", change)) ||
    existsSync(join(rootSpec, "specs", change))
  ) {
    throw new Error("Draft conflicts with existing project policy, change or source");
  }
  using scratch = mkdtempDisposableSync(join(directory, "intake-"));
  const dir = join(scratch.path, specRoot);
  const proposed = join(dir, "changes", change);
  mkdirSync(dir, { recursive: true });
  if (existsSync(rootSpec)) {
    cpSync(rootSpec, dir, { recursive: true });
  } else {
    writeFileSync(join(dir, "config.yaml"), "schema: spec-driven\n", { flag: "wx" });
  }
  cpSync(path, proposed, { recursive: true });
  requireWorkspaceDigest(proposed, seal, "Saved draft changed");
  const file = join(proposed, "tasks.md");
  writeFileSync(file, `${draftTasks(draft, [check.name]).join("\n\n")}\n`);
  writeFileSync(
    join(dir, "harness.json"),
    JSON.stringify({
      checks: [check.name],
      checkProfiles: { [check.name]: check },
    }),
    { flag: "wx" },
  );
  stageProbe(scratch.path, check);
  const selected = await selectedTask({ change }, scratch.path, specRoot, base);
  if (
    requiresArchitecture(selected.risk.level) ||
    selected.task.id !== "1.1" ||
    selected.task.writeScope.length !== 1 ||
    selected.task.writeScope[0] !== check.probe?.file ||
    selected.checks.length !== 1 ||
    selected.checks[0]?.name !== check.name
  ) {
    throw new Error("Expected one eligible low or medium risk module");
  }
  const checks = [check];
  const requirementsDigest = requirementsIdentity({ ...selected, checks, base, change });
  return { ...selected, checks, requirementsDigest };
}

/** Refuses a different checkout, policy, mapping or check after the approved baseline. */
export async function draftTask(
  approved: Awaited<ReturnType<typeof approvedDelivery>>,
  directory: string,
  root: string,
  original: string,
) {
  const { request, source, check, path, draft } = approved;
  const selected = await registeredTask(
    {
      directory,
      root,
      base: request.revision,
      specRoot: request.specRoot,
      path,
      seal: source.artifactDigest,
    },
    draft,
    check,
  );
  if (
    original !== source.proof.original ||
    selected.requirementsDigest !== source.proof.requirementsDigest
  ) {
    throw new Error("Approved draft inputs changed");
  }
  return selected;
}
