import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { bytesPerMebibyte } from "../bytes.js";
import { containedExisting, hasCode, isActiveChangeId, readOptionalText } from "./paths.js";

const exec = promisify(execFile);
const openSpecOutputLimitBytes = 16 * bytesPerMebibyte;
// OpenSpec exports its library entry point from dist/ and its CLI from bin/.
const cli = fileURLToPath(
  new URL("../bin/openspec.js", import.meta.resolve("@fission-ai/openspec")),
);

const stockSchema = "spec-driven";
const nearestRootSource = "nearest";
const packageSchemaSource = "package";

const OpenSpecArtifactStatus = {
  Done: "done",
  Skipped: "skipped",
} as const;

export const OpenSpecArtifact = {
  Proposal: "proposal",
  Design: "design",
  Specs: "specs",
} as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function openSpec(
  cwd: string,
  args: string[],
  ...items: string[]
): Promise<Record<string, unknown>> {
  const argv = [cli, ...args, "--json"];
  if (items.length > 0) {
    argv.push("--", ...items);
  }
  const { stdout } = await exec(process.execPath, argv, {
    cwd,
    env: { ...process.env, OPENSPEC_TELEMETRY: "0" },
    maxBuffer: openSpecOutputLimitBytes,
    windowsHide: true,
  }).catch((error: unknown) => {
    if (!isRecord(error) || typeof error.code !== "number") {
      throw error;
    }
    const detail = [error.stdout, error.stderr]
      .filter((line): line is string => typeof line === "string" && Boolean(line.trim()))
      .join("\n")
      .trim();
    throw new Error(`OpenSpec ${args[0]} failed (${error.code}): ${detail}`);
  });
  const payload: unknown = JSON.parse(stdout);
  if (!isRecord(payload)) {
    throw new Error("OpenSpec returned an invalid result");
  }
  return payload;
}

async function verifyRoot(payload: Record<string, unknown>, specRoot: string) {
  const { root } = payload;
  if (
    !isRecord(root) ||
    root.source !== nearestRootSource ||
    typeof root.path !== "string" ||
    (await realpath(join(root.path, "openspec"))) !== specRoot
  ) {
    throw new Error(`OpenSpec did not select the requested repository-local root: ${specRoot}`);
  }
}

/** Lists progress from the pinned OpenSpec CLI only when it used the requested local root. */
export async function listChanges(specRoot: string) {
  const result = await openSpec(dirname(specRoot), ["list"]);
  await verifyRoot(result, specRoot);
  if (!Array.isArray(result.changes)) {
    throw new Error("OpenSpec returned no change list");
  }
  return result.changes.map((change: unknown) => {
    if (!isRecord(change)) {
      throw new Error("Invalid OpenSpec change");
    }
    const { name, completedTasks, totalTasks } = change;
    if (
      typeof name !== "string" ||
      !isActiveChangeId(name) ||
      typeof completedTasks !== "number" ||
      !Number.isSafeInteger(completedTasks) ||
      typeof totalTasks !== "number" ||
      !Number.isSafeInteger(totalTasks) ||
      completedTasks < 0 ||
      completedTasks > totalTasks
    ) {
      throw new Error("Invalid OpenSpec change progress");
    }
    return { name, completedTasks, totalTasks };
  });
}

export async function requireStockSchema(specRoot: string) {
  const schema = await openSpec(dirname(specRoot), ["schema", "which", stockSchema]);
  if (schema.source !== packageSchemaSource) {
    throw new Error(
      `Intake requires the stock ${stockSchema} schema from the pinned OpenSpec package`,
    );
  }
}

export async function incompleteArtifacts(specRoot: string, change: string): Promise<string[]> {
  const result = await openSpec(dirname(specRoot), ["status", `--change=${change}`]);
  await verifyRoot(result, specRoot);
  if (result.schemaName !== stockSchema) {
    throw new Error(`Change '${change}' must use the stock ${stockSchema} schema`);
  }
  if (!Array.isArray(result.artifacts)) {
    throw new Error("OpenSpec returned no artifact statuses");
  }
  const incomplete: string[] = [];
  for (const artifact of result.artifacts) {
    if (
      !isRecord(artifact) ||
      typeof artifact.id !== "string" ||
      typeof artifact.status !== "string"
    ) {
      throw new Error("Invalid OpenSpec artifact status");
    }
    if (artifact.status === OpenSpecArtifactStatus.Skipped) {
      continue;
    }
    if (artifact.status !== OpenSpecArtifactStatus.Done) {
      incomplete.push(artifact.id);
    } else if (
      artifact.id === OpenSpecArtifact.Proposal ||
      artifact.id === OpenSpecArtifact.Design
    ) {
      // Stock status checks file presence. These two artifacts have no downstream parser.
      const changeDir = join(specRoot, "changes", change);
      const content = await readOptionalText(changeDir, join(changeDir, `${artifact.id}.md`));
      if (!content?.trim()) {
        incomplete.push(artifact.id);
      }
    }
  }
  return incomplete;
}

export async function validateReadyChange(specRoot: string, change: string) {
  // The stock validator reports untestable acceptance criteria as warnings in normal mode.
  await openSpec(dirname(specRoot), ["validate", "--strict", "--type", "change"], change);
}

/** Publishes a new stock change without replacing a concurrent or pre-existing change. */
export async function createRequirement(specRoot: string, change: string, requirement: string) {
  await verifyRoot(await openSpec(dirname(specRoot), ["list"]), specRoot);
  const changes = join(specRoot, "changes");
  await mkdir(changes, { recursive: true });
  const changeRoot = await containedExisting(specRoot, changes);
  const destination = join(changeRoot, change);
  try {
    await lstat(destination);
    throw new Error(
      `Change '${change}' already exists; use start without --requirement to inspect it`,
    );
  } catch (error) {
    if (!hasCode(error, "ENOENT")) {
      throw error;
    }
  }

  // Prepare a complete stock change on the same filesystem, then publish it in one rename.
  // A concurrent intake can only publish a nonempty directory, which rename cannot replace.
  const staging = await mkdtemp(join(changeRoot, ".intake-"));
  try {
    await mkdir(join(staging, "openspec"));
    await writeFile(join(staging, "openspec", "config.yaml"), `schema: ${stockSchema}\n`);
    await openSpec(staging, [
      "new",
      "change",
      change,
      "--schema",
      stockSchema,
      `--description=${requirement}`,
    ]);
    const prepared = join(staging, "openspec", "changes", change);
    await rename(prepared, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
