import { lstat, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { isRecord, requireStockSchema } from "../intake/openspec.js";
import { containedExisting, hasCode, isActiveChangeId } from "../intake/paths.js";
import { type IntakeRequest, type IntakeResult, startIntake } from "../intake/start.js";
import { parseTaskPlan } from "../intake/tasks.js";
import { type RiskPolicy, readRiskPolicy } from "../policy/routing.js";
import { digestBytes, digestTasks } from "./manifest-digest.js";
import { isCredentialPath, readStableFile } from "./manifest-files.js";

export type PlanningFile = {
  readonly path: string;
  readonly digest: string;
  readonly gitDigest?: string;
};

type PlanningInput = {
  readonly path: string;
  readonly bytes: Buffer;
};

export type SelectedChange = Omit<IntakeRequest, "requirement">;

async function optionalPath(root: string, path: string): Promise<string | undefined> {
  try {
    return await containedExisting(root, path);
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  }
}

async function optionalFile(
  root: string,
  path: string,
  {
    boundary = root,
    includeBytes = true,
    canonicalSpec = false,
  }: {
    boundary?: string;
    includeBytes?: boolean;
    canonicalSpec?: boolean;
  } = {},
): Promise<PlanningInput[]> {
  try {
    const candidate = join(root, path);
    const actual = await containedExisting(boundary, candidate);
    // A canonical spec is an authored artifact even in a credential-named capability.
    // Linked files still have their physical target checked against protected paths.
    if ((!canonicalSpec || actual !== candidate) && isCredentialPath(relative(root, actual))) {
      throw new Error(`OpenSpec input points into a credential path: ${path}`);
    }
    const identity = await lstat(actual);
    if (!identity.isFile()) {
      throw new Error(`Expected an OpenSpec file at '${path}'`);
    }
    // An uninterpreted file can affect skip-specs validation by its presence.
    const bytes = includeBytes
      ? await readStableFile(actual, identity, (file) => file.readFile())
      : Buffer.alloc(0);
    return [{ path, bytes }];
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      return [];
    }
    throw error;
  }
}

async function deltaInputs(root: string, boundary: string, path: string): Promise<PlanningInput[]> {
  const candidate = join(root, path);
  const directory = await optionalPath(boundary, candidate);
  if (directory === undefined) {
    return [];
  }

  if (directory !== candidate) {
    throw new Error(`Cannot freeze a linked OpenSpec directory: ${path}`);
  }

  const inputs: PlanningInput[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const entryPath = `${path}/${entry.name}`;
    if (entry.isDirectory()) {
      inputs.push(...(await deltaInputs(root, boundary, entryPath)));
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      if (entry.isSymbolicLink()) {
        const target = await optionalPath(boundary, join(root, entryPath));
        if (target === undefined || !(await stat(target)).isFile()) {
          throw new Error(
            `Cannot freeze an OpenSpec link to a missing or non-file target: ${entryPath}`,
          );
        }
      }
      const canonicalSpec = entry.name === "spec.md" && directory !== boundary;
      const includeBytes = /\.md$/iu.test(entry.name);
      if (!canonicalSpec && isCredentialPath(relative(boundary, join(root, entryPath)))) {
        if (includeBytes) {
          throw new Error(`Cannot freeze protected OpenSpec Markdown input: ${entryPath}`);
        }
        // Strict skip_specs validation counts the entry but does not need its contents.
        inputs.push({ path: entryPath, bytes: Buffer.alloc(0) });
        continue;
      }
      inputs.push(
        ...(await optionalFile(root, entryPath, { boundary, includeBytes, canonicalSpec })),
      );
    }
  }
  return inputs;
}

export async function capturePlanningFiles(
  { specRoot, change }: SelectedChange,
  preparedRoot = specRoot,
): Promise<readonly PlanningInput[]> {
  if (!isActiveChangeId(change)) {
    throw new Error("Expected the name of an active OpenSpec change");
  }
  const changes = await containedExisting(preparedRoot, join(preparedRoot, "changes"));
  const changeDir = join(changes, change);
  if (
    (await containedExisting(changes, changeDir)) !== changeDir ||
    !(await stat(changeDir)).isDirectory()
  ) {
    throw new Error(`Expected an active change directory for '${change}'`);
  }

  const prefix = `changes/${change}`;
  const tasksPath = `${prefix}/tasks.md`;
  let config = await optionalFile(specRoot, "config.yaml");
  if (config.length === 0) {
    config = await optionalFile(specRoot, "config.yml");
  }
  const profile = await optionalFile(specRoot, "harness.json");
  const changeDocs = (
    await Promise.all(
      [".openspec.yaml", "README.md", "proposal.md", "design.md", "tasks.md"].map((name) =>
        optionalFile(preparedRoot, `${prefix}/${name}`, { boundary: changeDir }),
      ),
    )
  ).flat();
  const deltaRoot = await optionalPath(changeDir, join(changeDir, "specs"));
  const deltas =
    deltaRoot === undefined ? [] : await deltaInputs(preparedRoot, deltaRoot, `${prefix}/specs`);
  const tasks = changeDocs.find(({ path }) => path === tasksPath);
  const capabilities = new Set(
    parseTaskPlan(tasks?.bytes.toString("utf8") ?? "").referencedCapabilities,
  );
  for (const { path } of deltas) {
    const match = /^(.+)\/spec\.md$/u.exec(path.slice(`${prefix}/specs/`.length));
    if (match?.[1] !== undefined) {
      capabilities.add(match[1]);
    }
  }
  const baselineRoot = await optionalPath(specRoot, join(specRoot, "specs"));
  const baselines =
    baselineRoot === undefined
      ? []
      : (
          await Promise.all(
            [...capabilities].map((capability) =>
              optionalFile(specRoot, `specs/${capability}/spec.md`, {
                boundary: baselineRoot,
                canonicalSpec: true,
              }),
            ),
          )
        ).flat();
  return [...config, ...profile, ...changeDocs, ...deltas, ...baselines].sort((a, b) =>
    a.path < b.path ? -1 : 1,
  );
}

export function planningFiles(
  inputs: readonly PlanningInput[],
  change: string,
  {
    includeProgress = false,
    normalizeTaskLineEndings = false,
  }: { includeProgress?: boolean; normalizeTaskLineEndings?: boolean } = {},
): readonly PlanningFile[] {
  return inputs.map(({ path, bytes }) => {
    if (includeProgress || path !== `changes/${change}/tasks.md`) {
      return { path, digest: digestBytes(bytes) };
    }
    const text = bytes.toString("utf8");
    const digest = digestTasks(text);
    return normalizeTaskLineEndings
      ? { path, digest, gitDigest: digestTasks(text.replaceAll("\r\n", "\n")) }
      : { path, digest };
  });
}

export async function intakeFromCapturedPlanning(
  change: SelectedChange,
  inputs: readonly PlanningInput[],
): Promise<{ intake: IntakeResult; checkNames: readonly string[]; riskPolicy: RiskPolicy }> {
  // Checking the live root ensures its schema cannot be silently replaced by
  // the stock one in the isolated copy.
  await requireStockSchema(change.specRoot);
  const staging = await mkdtemp(join(tmpdir(), "agentic-sdlc-captured-intake-"));
  try {
    const specRoot = join(staging, "openspec");
    await mkdir(join(specRoot, "changes", change.change), { recursive: true });
    for (const { path, bytes } of inputs) {
      const target = join(specRoot, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    const intake = await startIntake({ project: staging, specRoot, change: change.change });
    const profileFile = inputs.find(({ path }) => path === "harness.json");
    const profile: unknown =
      profileFile === undefined ? undefined : JSON.parse(profileFile.bytes.toString("utf8"));
    // startIntake validated these values from the same immutable file bytes.
    const checkNames: string[] =
      isRecord(profile) && Array.isArray(profile.checks)
        ? profile.checks.filter((check): check is string => typeof check === "string")
        : [];
    return {
      intake: { ...intake, project: change.project, specRoot: change.specRoot },
      checkNames,
      riskPolicy: readRiskPolicy(isRecord(profile) ? profile.riskPolicy : undefined),
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
