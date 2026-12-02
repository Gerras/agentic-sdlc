import { digestBytes } from "../runs/manifest-digest.js";
import type { WorkflowTransition } from "./definition.js";
import type {
  DispatchArtifactAddress,
  DispatchAttemptIdentity,
  DispatchReader,
  DispatchScope,
  SealedDispatchArtifact,
} from "./dispatch-state.js";
import {
  type ArtifactRef,
  type PortRefs,
  readArtifactRef,
  readStageMessage,
  type StageInvocation,
  StageMessageKind,
  type StageResult,
} from "./messages.js";
import { type StageContract, type StagePorts, type StageRef, stageContract } from "./registry.js";
import type { PinnedWorkflow } from "./validate.js";

export function sameAttempt(
  first: DispatchAttemptIdentity,
  second: DispatchAttemptIdentity,
): boolean {
  return (
    first.runId === second.runId &&
    first.nodeId === second.nodeId &&
    first.attemptId === second.attemptId
  );
}

function checkScope(actual: DispatchScope, expected: DispatchScope, label: string): void {
  if (
    actual.project !== expected.project ||
    actual.specRoot !== expected.specRoot ||
    actual.change !== expected.change ||
    actual.requirementsRevision !== expected.requirementsRevision ||
    actual.baseRevision !== expected.baseRevision ||
    actual.baseDigest !== expected.baseDigest
  ) {
    throw new Error(`${label} is stale or belongs to another change or base`);
  }
}

export function checkPorts(contract: StagePorts, refs: PortRefs, label: string): void {
  for (const [port, ref] of Object.entries(refs)) {
    if (!Object.hasOwn(contract, port) || contract[port]?.type !== ref.type) {
      throw new Error(`${label} port "${port}" has an undeclared or incompatible artifact type`);
    }
  }
  for (const [port, declaration] of Object.entries(contract)) {
    if (declaration.required !== false && !Object.hasOwn(refs, port)) {
      throw new Error(`${label} is missing required port "${port}"`);
    }
  }
}

export function requireStage(
  stages: readonly StageContract[],
  stage: StageRef,
  label: string,
): StageContract {
  const registered = stageContract(stages, stage);
  if (registered === undefined) {
    throw new Error(`${label} uses unregistered stage ${stage.id}@${stage.version}`);
  }
  return registered;
}

export interface AcceptedAttempt {
  readonly invocation: StageInvocation;
  readonly result: StageResult;
  readonly stage: StageContract;
  readonly route: WorkflowTransition["route"] | undefined;
}

export async function readAccepted(
  reader: DispatchReader,
  scope: DispatchScope,
  runId: string,
  attemptId: string,
  workflow?: PinnedWorkflow,
): Promise<AcceptedAttempt> {
  const label = `Accepted attempt "${attemptId}"`;
  const accepted = await reader.readAcceptedAttempt(runId, attemptId);
  if (accepted === undefined) {
    throw new Error(`${label} is missing from run "${runId}"`);
  }
  checkScope(accepted.scope, scope, label);
  const invocation = readStageMessage(accepted.invocation);
  const result = readStageMessage(accepted.result);
  if (
    invocation.message !== StageMessageKind.Invoke ||
    result.message !== StageMessageKind.Result ||
    invocation.runId !== runId ||
    invocation.attemptId !== attemptId ||
    !sameAttempt(invocation, result)
  ) {
    throw new Error(`${label} does not match its invocation and result identity`);
  }
  const { graph, stages } = workflow ?? accepted.workflow;
  const origin = graph.nodes.find(({ id }) => id === invocation.nodeId);
  if (origin?.stage.id !== accepted.stage.id || origin.stage.version !== accepted.stage.version) {
    throw new Error(`${label} does not use its registered workflow node stage`);
  }
  const stage = requireStage(stages, origin.stage, label);
  const outcome = Object.hasOwn(stage.outcomes, result.outcome)
    ? stage.outcomes[result.outcome]
    : undefined;
  if (outcome === undefined) {
    throw new Error(`${label} has undeclared outcome "${result.outcome}"`);
  }
  checkPorts(stage.inputs, invocation.inputs, `${label} invocation`);
  checkPorts(outcome.outputs, result.outputs, `${label} result`);
  const route = graph.transitions.find(
    ({ from, outcome }) => from === result.nodeId && outcome === result.outcome,
  )?.route;
  return { invocation, result, stage, route };
}

export async function readSealedArtifact(
  reader: DispatchReader,
  scope: DispatchScope,
  address: DispatchArtifactAddress,
  label: string,
  expectedType: string,
  expectedRef?: ArtifactRef,
): Promise<SealedDispatchArtifact | undefined> {
  const artifact = await reader.readArtifact(address);
  if (artifact === undefined) {
    if (expectedRef !== undefined) {
      throw new Error(`${label} is missing its sealed artifact`);
    }
    return undefined;
  }
  checkScope(artifact.scope, scope, label);
  const ref = readArtifactRef(artifact.ref, label);
  const bytes = Uint8Array.from(artifact.bytes);
  if (
    ref.type !== expectedType ||
    (expectedRef !== undefined &&
      (ref.type !== expectedRef.type || ref.digest !== expectedRef.digest))
  ) {
    throw new Error(`${label} has an incompatible artifact reference`);
  }
  if (digestBytes(bytes) !== ref.digest) {
    throw new Error(`${label} does not match its sealed artifact digest`);
  }
  return { ref, bytes };
}
