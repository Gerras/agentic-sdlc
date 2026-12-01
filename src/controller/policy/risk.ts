import { isRecord } from "../intake/openspec.js";
import { stableTaskId } from "../intake/task-mapping.js";
import { PolicyAction, PolicyStage, RiskLevel, type RiskPolicy } from "./contracts.js";
import { canonicalScopePath, scopesOverlap } from "./policy-paths.js";

const defaultPaths = {
  ".github/workflows": RiskLevel.High,
  api: RiskLevel.High,
  contracts: RiskLevel.High,
  migrations: RiskLevel.High,
} as const;

const defaultPrivileges = {
  [PolicyAction.ContractChange]: RiskLevel.High,
  [PolicyAction.PrivilegedCommand]: RiskLevel.High,
  [PolicyAction.ExternalEffect]: RiskLevel.Critical,
} as const;

const levels = Object.values(RiskLevel);

const shortPath = [PolicyStage.Plan, PolicyStage.Implement, PolicyStage.Verify] as const;
const reviewPath = [...shortPath, PolicyStage.Review, PolicyStage.Accept] as const;
const architecturePath = [PolicyStage.Architecture, ...reviewPath] as const;

const defaultStages: Record<RiskLevel, readonly PolicyStage[]> = {
  [RiskLevel.Low]: [...shortPath, PolicyStage.Accept],
  [RiskLevel.Medium]: reviewPath,
  [RiskLevel.High]: architecturePath,
  [RiskLevel.Critical]: architecturePath,
};

export function stagesFor(risk: RiskLevel): readonly PolicyStage[] {
  return [...defaultStages[risk]];
}

function readLevel(value: unknown, label: string): RiskLevel {
  const level = levels.find((level) => level === value);
  if (level === undefined) {
    throw new Error(`${label} must be one of ${levels.join(", ")}.`);
  }
  return level;
}

function readClassifications(
  value: unknown,
  label: string,
  normalize: (key: string) => string,
): Record<string, RiskLevel> {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object.`);
  }

  const classifications = new Map<string, RiskLevel>();
  for (const key of Object.keys(value).sort()) {
    const normalized = normalize(key);
    if (classifications.has(normalized)) {
      throw new Error(`${label} has duplicate entry ${JSON.stringify(normalized)}.`);
    }
    classifications.set(normalized, readLevel(value[key], `${label}.${key}`));
  }
  return Object.fromEntries(classifications);
}

function riskPath(path: string): string {
  return path.toLowerCase();
}

function readPathRule(key: string): string {
  if (key.trim() !== key) {
    throw new Error("riskPolicy.paths keys cannot have surrounding whitespace.");
  }
  return riskPath(canonicalScopePath(key, "riskPolicy.paths key"));
}

function readTaskRule(key: string): string {
  if (!stableTaskId.test(key)) {
    throw new Error(`Invalid riskPolicy.tasks ID ${JSON.stringify(key)}.`);
  }
  return key;
}

function readPrivilege(key: string): string {
  if (!Object.hasOwn(defaultPrivileges, key)) {
    throw new Error(`Unknown riskPolicy.privileges action ${JSON.stringify(key)}.`);
  }
  return key;
}

function readProfile(value: unknown, sealed: boolean): RiskPolicy {
  const raw = value === undefined && !sealed ? {} : value;
  if (!isRecord(raw)) {
    throw new Error("riskPolicy must be an object.");
  }

  const fields = ["defaultRisk", "paths", "tasks", "privileges"] as const;
  for (const key of Object.keys(raw)) {
    if (!fields.some((field) => field === key)) {
      throw new Error(`Unknown riskPolicy field ${JSON.stringify(key)}.`);
    }
  }
  if (sealed) {
    for (const field of fields) {
      if (!Object.hasOwn(raw, field) || raw[field] === undefined) {
        throw new Error(`Sealed riskPolicy is missing ${field}.`);
      }
    }
  }

  const paths = readClassifications(raw.paths, "riskPolicy.paths", readPathRule);
  const privileges = readClassifications(raw.privileges, "riskPolicy.privileges", readPrivilege);
  const appliedPaths = sealed ? paths : { ...defaultPaths, ...paths };
  const appliedPrivileges = sealed ? privileges : { ...defaultPrivileges, ...privileges };
  return {
    defaultRisk:
      raw.defaultRisk === undefined
        ? RiskLevel.Low
        : readLevel(raw.defaultRisk, "riskPolicy.defaultRisk"),
    paths: Object.fromEntries(
      Object.keys(appliedPaths)
        .sort()
        .map((path) => [path, appliedPaths[path]]),
    ),
    tasks: readClassifications(raw.tasks, "riskPolicy.tasks", readTaskRule),
    privileges: {
      [PolicyAction.ContractChange]: readLevel(
        appliedPrivileges[PolicyAction.ContractChange],
        "riskPolicy.privileges.contract_change",
      ),
      [PolicyAction.PrivilegedCommand]: readLevel(
        appliedPrivileges[PolicyAction.PrivilegedCommand],
        "riskPolicy.privileges.privileged_command",
      ),
      [PolicyAction.ExternalEffect]: readLevel(
        appliedPrivileges[PolicyAction.ExternalEffect],
        "riskPolicy.privileges.external_effect",
      ),
    },
  };
}

export function readRiskPolicy(value: unknown): RiskPolicy {
  return readProfile(value, false);
}

// Replay uses the captured rules even after the built-in defaults change.
export function readSealedRiskPolicy(value: unknown): RiskPolicy {
  return readProfile(value, true);
}

export function higherRisk(left: RiskLevel, right: RiskLevel): RiskLevel {
  return levels.indexOf(left) >= levels.indexOf(right) ? left : right;
}

export function assessRisk(
  policy: RiskPolicy,
  taskId: string,
  scope: readonly string[],
  action: PolicyAction,
): RiskLevel {
  const taskRisk = Object.hasOwn(policy.tasks, taskId) ? policy.tasks[taskId] : undefined;
  // A task ID is local to its change, so a shared rule can only raise the project default.
  let risk = higherRisk(policy.defaultRisk, taskRisk ?? policy.defaultRisk);
  const paths = scope.map(riskPath);

  for (const [rule, classification] of Object.entries(policy.paths)) {
    if (classification !== undefined && paths.some((path) => scopesOverlap(rule, path))) {
      risk = higherRisk(risk, classification);
    }
  }
  if (action !== PolicyAction.Edit) {
    risk = higherRisk(risk, policy.privileges[action]);
  }
  return risk;
}
