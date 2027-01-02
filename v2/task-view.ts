import { mkdtempDisposableSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { IntakeStatus } from "../src/controller/intake/intake-status.js";
import {
  type IntakeRequest,
  type IntakeResult,
  startIntake,
} from "../src/controller/intake/start.js";
import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import { checkout } from "./candidate.js";
import { CheckPhase, readTaskProfiles } from "./check.js";
import { type PilotAdmission, requirePilotTask } from "./pilot-admission.js";
import { outside, resolveTarget, type StartRequest } from "./start-inputs.js";

/** Requires a fully mapped change for both inspection and admission. */
export async function readyChange(request: IntakeRequest) {
  return mappedChange(await startIntake(request));
}

/** Requires all scenario and check references before identifying runnable tasks. */
function mappedChange(intake: IntakeResult) {
  if (intake.status !== IntakeStatus.Ready) {
    throw new Error("The approved OpenSpec task must have complete mappings");
  }
  return { ...intake, profileFor: readTaskProfiles(intake.specRoot, intake.tasks) };
}

/** Applies the same scoped check requirements before offering or admitting a task. */
export function taskProfile(
  intake: Awaited<ReturnType<typeof readyChange>>,
  task: ReadyIntakeTask,
) {
  if (task.checks.length === 0 || task.writeScope.length === 0) {
    throw new Error("Selected task requires a named check and write scope");
  }
  const profile = intake.profileFor(task);
  if (
    new Set(task.checks).size !== profile.checks.length ||
    !profile.checks.some((check) => check.phase === CheckPhase.PreReview)
  ) {
    throw new Error("Approved task requires distinct named checks and a pre-review check");
  }
  for (const check of profile.checks) {
    readFileSync(join(intake.project, check.file));
  }
  return profile;
}

/** Reads the committed graph without opening run storage or initializing a model. */
export async function taskView(
  request: Pick<StartRequest, "project" | "specRoot" | "revision" | "change">,
) {
  const { project, base, specRoot } = resolveTarget(request);
  const temporary = realpathSync(tmpdir());
  if (!outside(project, temporary)) {
    throw new Error("Task inspection requires a temporary directory outside the project");
  }
  using scratch = mkdtempDisposableSync(join(temporary, "pi-tasks-"));
  const root = join(scratch.path, "candidate");
  checkout(project, root, base);
  const { change } = request;
  const tasks = taskRows(await startIntake({ project: root, specRoot, change }));
  return { project, specRoot, change, base, tasks };
}

/** Reuses an existing inspection checkout without pinning the repository a second time. */
export function taskRows(result: IntakeResult) {
  const intake = mappedChange(result);
  return intake.tasks.map((task) => {
    const { id, description, checked, dependsOn } = task;
    const eligible = intake.initialTaskIds.includes(id);
    if (eligible) {
      taskProfile(intake, task);
    }
    return { id, description, checked, dependsOn, eligible };
  });
}

/** Binds one eligible task to its governing files, policy and independent checks before admission. */
export async function selectedTask(
  request: Pick<StartRequest, "taskId" | "change" | "awaitPlanApproval">,
  root: string,
  specRoot: string,
  base: string,
  pilot?: PilotAdmission,
) {
  const intake = await readyChange({
    project: root,
    specRoot,
    change: request.change,
  });
  const tasks = intake.tasks.filter((task) => !task.checked);
  if (request.taskId === undefined && tasks.length > 1) {
    throw new Error("Multiple outstanding tasks. Select one with --task <id>");
  }
  const task =
    request.taskId === undefined ? tasks[0] : tasks.find((item) => item.id === request.taskId);
  if (!task || !intake.initialTaskIds.includes(task.id)) {
    throw new Error("Select an outstanding task eligible under the approved dependencies");
  }
  const { risk, checks, protectedChecks } = taskProfile(intake, task);
  const specPath = relative(root, intake.specRoot).replaceAll("\\", "/");
  const protectedPaths = [specPath, ...protectedChecks, ".gitattributes", ".gitignore", ".pi"];
  const requirements = intake.scenarios.filter((scenario) => task.scenarios.includes(scenario.id));

  const changeDir = join(intake.specRoot, "changes", request.change);
  const artifacts = ["proposal.md", "design.md"].map((file) =>
    readFileSync(join(changeDir, file), "utf8"),
  );

  if (pilot) {
    if (intake.tasks.length !== 1) {
      throw new Error("Subscription pilot must have one task");
    }
    requirePilotTask(task, checks, base, root, pilot);
  }
  const occupied = request.awaitPlanApproval
    ? { occupiedTaskIds: intake.tasks.map(({ id }) => id) }
    : {};
  return { task, risk, checks, protectedPaths, requirements, artifacts, occupied };
}
