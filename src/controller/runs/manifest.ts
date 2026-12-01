import { readFile, realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../intake/openspec.js";
import { containedExisting } from "../intake/paths.js";
import type { EffectiveScenario } from "../intake/scenarios.js";
import type { IntakeRequest, IntakeResult } from "../intake/start.js";
import type { IntakeTask } from "../intake/tasks.js";
import type { RiskPolicy } from "../policy/routing.js";
import { deliveryWorkflow } from "../workflow/delivery.js";
import { type PinnedWorkflow, validateWorkflow } from "../workflow/validate.js";
import {
  type BaseManifest,
  BaseManifestKind,
  captureGitBase,
  gitBaseRevision,
} from "./manifest-base.js";
import { digestRecord } from "./manifest-digest.js";
import {
  capturePlanningFiles,
  intakeFromCapturedPlanning,
  type PlanningFile,
  planningFiles,
  type SelectedChange,
} from "./manifest-planning.js";

export type StartRequest = IntakeRequest & { revision?: string; workflow?: string };
export { deliveryWorkflowId as defaultWorkflow } from "../workflow/delivery.js";

const startPolicy = Object.freeze({
  mode: "deterministic",
  providerCalls: 0,
} as const);

type IntakeToolchain = {
  readonly node: { readonly executable: string; readonly version: string };
  readonly openSpec: { readonly executable: string; readonly version: string };
  readonly platform: NodeJS.Platform;
  readonly arch: NodeJS.Architecture;
};

export type StartInputManifest = {
  readonly schemaVersion: 1;
  readonly digest: string;
  readonly target: SelectedChange;
  readonly base: BaseManifest;
  readonly planningDigest: string;
  readonly planningFiles: readonly PlanningFile[];
  readonly intakeDigest: string;
  readonly scenarios: readonly EffectiveScenario[];
  readonly tasks: readonly Omit<IntakeTask, "checked">[];
  readonly checkNames: readonly string[];
  readonly workflow: PinnedWorkflow;
  readonly policy: typeof startPolicy & {
    readonly workflow: string;
    readonly workflowVersion: number;
    readonly riskPolicy: RiskPolicy;
  };
  readonly toolchain: IntakeToolchain;
};

export async function canonicalStartRequest(
  request: StartRequest,
): Promise<{ request: StartRequest; fingerprint: string }> {
  const project = await realpath(request.project);
  const specRoot = await containedExisting(project, resolve(project, request.specRoot));
  if (basename(specRoot) !== "openspec" || !(await stat(specRoot)).isDirectory()) {
    throw new Error("--spec-root must select an openspec directory inside the project");
  }

  const { change, requirement, revision, workflow } = request;
  const canonical: StartRequest = {
    project,
    specRoot,
    change,
    ...(requirement === undefined ? {} : { requirement }),
    ...(revision === undefined ? {} : { revision }),
    ...(workflow === undefined ? {} : { workflow }),
  };
  return { request: canonical, fingerprint: digestRecord(canonical) };
}

async function intakeToolchain(): Promise<IntakeToolchain> {
  const entry = import.meta.resolve("@fission-ai/openspec");
  const manifest: unknown = JSON.parse(await readFile(new URL("../package.json", entry), "utf8"));
  if (!isRecord(manifest) || typeof manifest.version !== "string") {
    throw new Error("The installed OpenSpec package has no version");
  }
  return {
    node: { executable: process.execPath, version: process.version },
    openSpec: {
      executable: fileURLToPath(new URL("../bin/openspec.js", entry)),
      version: manifest.version,
    },
    platform: process.platform,
    arch: process.arch,
  };
}

function makeManifest(
  target: SelectedChange,
  gitBase: BaseManifest | undefined,
  files: readonly PlanningFile[],
  intake: IntakeResult,
  checkNames: readonly string[],
  riskPolicy: RiskPolicy,
  toolchain: IntakeToolchain,
  workflow: PinnedWorkflow,
): StartInputManifest {
  const planningDigest = digestRecord(files);
  const base = gitBase ?? {
    kind: BaseManifestKind.PlanningFiles,
    revision: planningDigest,
    digest: planningDigest,
  };
  const inputs = {
    schemaVersion: 1,
    target,
    base,
    planningDigest,
    planningFiles: files,
    intakeDigest: digestRecord(intake),
    scenarios: intake.scenarios,
    tasks: intake.tasks.map(({ checked: _progress, ...task }) => task),
    checkNames,
    workflow,
    policy: {
      ...startPolicy,
      workflow: workflow.graph.id,
      workflowVersion: workflow.graph.version,
      riskPolicy,
    },
    toolchain,
  } as const;
  return { ...inputs, digest: digestRecord(inputs) };
}

export async function prospectiveRevision(
  target: SelectedChange,
  preparedRoot: string,
): Promise<string> {
  const gitRevision = await gitBaseRevision(target.project);
  if (gitRevision !== undefined) {
    return gitRevision;
  }
  const planning = await capturePlanningFiles(target, preparedRoot);
  return digestRecord(planningFiles(planning, target.change));
}

export async function captureStartInputs(
  request: SelectedChange,
  workflow = validateWorkflow(deliveryWorkflow),
): Promise<{ intake: IntakeResult; manifest: StartInputManifest }> {
  const target = { project: request.project, specRoot: request.specRoot, change: request.change };
  const [gitBase, planning, toolchain] = await Promise.all([
    captureGitBase(target),
    capturePlanningFiles(target),
    intakeToolchain(),
  ]);
  const { intake, checkNames, riskPolicy } = await intakeFromCapturedPlanning(target, planning);
  const [currentBase, currentPlanning] = await Promise.all([
    captureGitBase(target),
    capturePlanningFiles(target),
  ]);
  if (
    gitBase?.revision !== currentBase?.revision ||
    gitBase?.digest !== currentBase?.digest ||
    digestRecord(planningFiles(planning, target.change, { includeProgress: true })) !==
      digestRecord(planningFiles(currentPlanning, target.change, { includeProgress: true }))
  ) {
    throw new Error(
      "Inputs changed while capturing the start manifest. Retry with current inputs.",
    );
  }
  return {
    intake,
    manifest: makeManifest(
      target,
      gitBase,
      planningFiles(planning, target.change, {
        normalizeTaskLineEndings:
          gitBase?.kind === BaseManifestKind.Git &&
          gitBase.taskFile !== null &&
          "normalizeLineEndings" in gitBase.taskFile &&
          gitBase.taskFile.normalizeLineEndings,
      }),
      intake,
      checkNames,
      riskPolicy,
      toolchain,
      workflow,
    ),
  };
}
