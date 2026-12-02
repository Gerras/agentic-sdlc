import { isRunId } from "../../run-id.js";

export const stageMessageVersion = 1;
export const StageMessageKind = { Invoke: "invoke", Result: "result" } as const;

export interface ArtifactRef {
  readonly type: string;
  readonly digest: string;
}

export type PortRefs = Readonly<Record<string, ArtifactRef>>;

interface StageIdentity {
  readonly version: typeof stageMessageVersion;
  readonly runId: string;
  readonly nodeId: string;
  readonly attemptId: string;
}

export interface StageInvocation extends StageIdentity {
  readonly message: typeof StageMessageKind.Invoke;
  readonly inputs: PortRefs;
}

export interface StageResult extends StageIdentity {
  readonly message: typeof StageMessageKind.Result;
  readonly outcome: string;
  readonly outputs: PortRefs;
}

export type StageMessage = StageInvocation | StageResult;

const artifactType = /^[a-z][a-z0-9-]*@[1-9][0-9]*$/u;
const artifactDigest = /^sha256:[0-9a-f]{64}$/u;

const artifactFields = ["type", "digest"] as const;
const identityFields = ["version", "message", "runId", "nodeId", "attemptId"] as const;
const invocationFields = [...identityFields, "inputs"] as const;
const resultFields = [...identityFields, "outcome", "outputs"] as const;

export function isArtifactType(value: unknown): value is string {
  return typeof value === "string" && artifactType.test(value);
}

function readOwnFields(value: unknown, label: string): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    throw new Error(`${label} must be a JSON object with own fields`);
  }

  const fields = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || !descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new Error(`${label} must contain only own enumerable JSON fields`);
    }
    fields.set(key, descriptor.value);
  }
  return fields;
}

function requireFields(
  fields: ReadonlyMap<string, unknown>,
  expected: readonly string[],
  label: string,
) {
  for (const key of expected) {
    if (!fields.has(key)) {
      throw new Error(`${label} is missing field ${JSON.stringify(key)}`);
    }
  }
  for (const key of fields.keys()) {
    if (!expected.includes(key)) {
      throw new Error(`${label} has unexpected field ${JSON.stringify(key)}`);
    }
  }
}

function readId(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a nonempty string`);
  }
  return value;
}

export function readArtifactRef(value: unknown, label = "Artifact reference"): ArtifactRef {
  const fields = readOwnFields(value, label);
  requireFields(fields, artifactFields, label);
  const type = fields.get("type");
  const digest = fields.get("digest");
  if (!isArtifactType(type)) {
    throw new Error(`${label} has an invalid artifact type`);
  }
  if (typeof digest !== "string" || !artifactDigest.test(digest)) {
    throw new Error(`${label} has an invalid SHA-256 digest`);
  }
  return Object.freeze({ type, digest });
}

function readPortRefs(value: unknown, label: string): PortRefs {
  const fields = readOwnFields(value, label);
  // The empty null-prototype object has no inherited names and receives only validated refs.
  const ports = Object.create(null) as Record<string, ArtifactRef>;
  for (const [name, ref] of fields) {
    readId(name, `${label} port name`);
    ports[name] = readArtifactRef(ref, `${label} port ${JSON.stringify(name)}`);
  }
  return Object.freeze(ports);
}

function readIdentity(fields: ReadonlyMap<string, unknown>): StageIdentity {
  if (fields.get("version") !== stageMessageVersion) {
    throw new Error("Unsupported stage message version");
  }
  const runId = fields.get("runId");
  if (!isRunId(runId)) {
    throw new Error("Stage message runId must be a lowercase UUIDv4");
  }
  return {
    version: stageMessageVersion,
    runId,
    nodeId: readId(fields.get("nodeId"), "Stage message nodeId"),
    attemptId: readId(fields.get("attemptId"), "Stage message attemptId"),
  };
}

export function readStageMessage(value: unknown): StageMessage {
  const fields = readOwnFields(value, "Stage message");
  const message = fields.get("message");
  switch (message) {
    case StageMessageKind.Invoke:
      requireFields(fields, invocationFields, "Stage invocation");
      return Object.freeze({
        ...readIdentity(fields),
        message,
        inputs: readPortRefs(fields.get("inputs"), "Stage invocation inputs"),
      });
    case StageMessageKind.Result:
      requireFields(fields, resultFields, "Stage result");
      return Object.freeze({
        ...readIdentity(fields),
        message,
        outcome: readId(fields.get("outcome"), "Stage result outcome"),
        outputs: readPortRefs(fields.get("outputs"), "Stage result outputs"),
      });
    default:
      throw new Error("Stage message must specify invoke or result");
  }
}
