import { stat } from "node:fs/promises";
import { join } from "node:path";
import { containedExisting, hasCode, isCapabilitySegment, readOptionalText } from "./paths.js";

export type EffectiveScenario = {
  id: string;
  capability: string;
  requirement: string;
  requirementText: string;
  scenario: string;
  text: string;
};

type SpecUpdate = {
  id: string;
  sourceRoot: string;
  source: string;
  targetRoot: string;
  target: string;
  exists: boolean;
};

type OpenSpecMerge = {
  buildUpdatedSpec(
    update: SpecUpdate,
    change: string,
    options: { silent: boolean },
  ): Promise<{ rebuilt: string }>;
};

type OpenSpecParser = {
  MarkdownParser: new (
    content: string,
  ) => {
    parseSpec(capability: string): {
      requirements: {
        name: string;
        text: string;
        scenarios: { name: string; rawText: string }[];
      }[];
    };
  };
};

type OpenSpecDiscovery = {
  discoverSpecFiles(root: string): Promise<{ id: string; specFile: string }[]>;
};

// OpenSpec 2.2.0 ships these modules and their declarations in dist, but its
// package exports only the entry point. Keep the internal imports tied to that pin.
const openSpecEntry = import.meta.resolve("@fission-ai/openspec");
const [merge, parser, discovery]: [OpenSpecMerge, OpenSpecParser, OpenSpecDiscovery] =
  await Promise.all([
    import(new URL("./core/specs-apply.js", openSpecEntry).href),
    import(new URL("./core/parsers/markdown-parser.js", openSpecEntry).href),
    import(new URL("./utils/spec-discovery.js", openSpecEntry).href),
  ]);

function capabilitySegments(capability: string): string[] {
  const segments = capability.split("/");
  if (!segments.every(isCapabilitySegment)) {
    throw new Error(`Invalid OpenSpec capability path '${capability}'`);
  }
  return segments;
}

async function optionalPath(root: string, candidate: string): Promise<string | undefined> {
  try {
    return await containedExisting(root, candidate);
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  }
}

async function regularFile(root: string, candidate: string): Promise<string | undefined> {
  const file = await optionalPath(root, candidate);
  if (file !== undefined && !(await stat(file)).isFile()) {
    throw new Error(`Expected an OpenSpec file at '${candidate}'`);
  }
  return file;
}

async function readEffectiveSpec(
  root: string,
  change: string,
  capability: string,
  delta: string | undefined,
): Promise<string | undefined> {
  const destination = join(root, "specs", ...capabilitySegments(capability), "spec.md");
  const target = await regularFile(root, destination);
  if (delta === undefined) {
    return target === undefined ? undefined : readOptionalText(root, target);
  }

  const source = await regularFile(root, delta);
  if (source === undefined) {
    throw new Error(`The OpenSpec delta '${delta}' disappeared during intake`);
  }
  // The pinned merger uses these roots only to authorize file reads. The
  // harness already resolved links and requires both paths to stay in root.
  const { rebuilt } = await merge.buildUpdatedSpec(
    {
      id: capability,
      sourceRoot: root,
      source,
      targetRoot: root,
      target: target ?? destination,
      exists: target !== undefined,
    },
    change,
    { silent: true },
  );
  return rebuilt;
}

export async function resolveScenarios(
  specRoot: string,
  change: string,
  additionalCapabilities: ReadonlySet<string> = new Set(),
): Promise<EffectiveScenario[]> {
  if (!isCapabilitySegment(change) || change.toLowerCase() === "archive") {
    throw new Error(`Invalid active OpenSpec change '${change}'`);
  }
  const root = await containedExisting(specRoot, specRoot);
  const changeDir = await containedExisting(root, join(root, "changes", change));
  const deltaRoot = await optionalPath(root, join(changeDir, "specs"));
  const deltas = deltaRoot === undefined ? [] : await discovery.discoverSpecFiles(deltaRoot);
  const deltaByCapability = new Map(deltas.map(({ id, specFile }) => [id, specFile]));

  // Untouched capabilities participate when the task plan explicitly refers to them.
  const capabilities = [
    ...new Set([...deltaByCapability.keys(), ...additionalCapabilities]),
  ].sort();
  const scenarios: EffectiveScenario[] = [];
  const ids = new Set<string>();
  for (const capability of capabilities) {
    const content = await readEffectiveSpec(
      root,
      change,
      capability,
      deltaByCapability.get(capability),
    );
    if (content === undefined) {
      continue;
    }
    const spec = new parser.MarkdownParser(content).parseSpec(capability);
    for (const requirement of spec.requirements) {
      for (const scenario of requirement.scenarios) {
        const id = `${capability}#${encodeURIComponent(requirement.name)}/${encodeURIComponent(scenario.name)}`;
        if (ids.has(id)) {
          throw new Error(`Duplicate effective OpenSpec scenario '${id}'`);
        }
        ids.add(id);
        scenarios.push({
          id,
          capability,
          requirement: requirement.name,
          requirementText: requirement.text,
          scenario: scenario.name,
          text: scenario.rawText,
        });
      }
    }
  }
  return scenarios;
}
