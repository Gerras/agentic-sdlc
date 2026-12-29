import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { type Attempt, type CheckEvidence, requireCandidate } from "./attempt.js";
import { artifactDigest } from "./bindings.js";
import { digest } from "./candidate.js";
import { checkResult, type NamedCheck } from "./check.js";
import {
  checkImage,
  checkProfile,
  createCheck,
  executeCheck,
  inspectCheck,
} from "./check-container.js";
import {
  checkDocker,
  type DockerIdentity,
  dockerIdentity,
  reconcileCheck,
} from "./check-docker.js";
import type { BudgetWriter } from "./inference-access.js";
import { invocation } from "./invoke.js";
import { type Admission, type RunState, readTransactionalRun, writeRun } from "./workflow-state.js";

/** Identifies the current check effect in the authoritative native workflow document. */
export interface CheckLaunch {
  binding: CheckEvidence["binding"];
  check: NamedCheck;
  docker: DockerIdentity;
  profile: typeof checkProfile;
  prior: { invocationId: string; container: string | null; removed: boolean }[];
  container?: string;
  imageId?: string;
}

/** The immutable launch identity labels the container before its daemon-assigned ID is known. */
function launchOwner(launch: CheckLaunch) {
  const { container: _container, imageId: _imageId, ...admission } = launch;
  return artifactDigest(admission);
}

/** Builds a check-only tree with the exact sealed bytes and no repository metadata. */
function stageCheck(attempt: Attempt, directory: string, id: string) {
  const root = join(directory, `check-input-${id}`);
  mkdirSync(root);
  cpSync(attempt.root, root, {
    recursive: true,
    filter: (path) => path !== join(attempt.root, ".git"),
  });
  if (digest(root) !== attempt.candidate.digest) {
    throw new Error("Check input does not reproduce the sealed candidate");
  }
  return root;
}

/** Proves the launch is for the currently requested candidate, Plan, and named check. */
function requireLaunch(
  launch: CheckLaunch,
  attempt: Attempt,
  check: NamedCheck,
  inputs: Admission,
) {
  const binding = launch.binding;
  if (
    binding.runId !== inputs.runId ||
    binding.requirementsDigest !== inputs.requirementsDigest ||
    binding.candidateDigest !== attempt.candidate.digest ||
    binding.candidateInvocationId !== attempt.candidate.binding.invocationId ||
    binding.taskId !== attempt.candidate.binding.taskId ||
    binding.planDigest !== attempt.candidate.binding.planDigest ||
    binding.planInvocationId !== attempt.candidate.binding.planInvocationId ||
    artifactDigest(launch.check) !== artifactDigest(check) ||
    artifactDigest(launch.profile) !== artifactDigest(checkProfile)
  ) {
    throw new Error("Prior check launch does not match the sealed inputs");
  }
}

/** Runs Docker and reconciles the exact container on success, failure or graceful close.
 * The committed launch remains available if process death interrupts cleanup. */
async function observeCheck(
  inputs: Admission,
  state: RunState,
  attempt: Attempt,
  launch: CheckLaunch,
  runtime: BudgetWriter,
  context: Context,
): Promise<CheckEvidence> {
  const { check } = launch;
  const id = launch.binding.invocationId;
  const owner = launchOwner(launch);
  runtime.signal.throwIfAborted();
  const root = stageCheck(attempt, inputs.directory, id);
  const docker = checkDocker(inputs.directory, launch.docker);
  let container: string | undefined;
  try {
    container = createCheck(docker, id, owner, root, check.file);
    const profile = inspectCheck(docker, container, root, check.file);
    const started: CheckLaunch = { ...launch, container, imageId: profile.imageId };
    await runtime.commit(async (tx) => {
      const current = await readTransactionalRun(tx, runtime.conversationId);
      if (artifactDigest(current.activeCheck ?? null) !== artifactDigest(launch)) {
        throw new Error("Check process ownership changed");
      }
      current.activeCheck = started;
      await writeRun(tx, runtime.conversationId, current);
      return undefined;
    }, context);
    state.activeCheck = started;
    const result = await executeCheck(docker, container, runtime.signal);
    requireCandidate(attempt);
    if (digest(root) !== attempt.candidate.digest) {
      throw new Error("Check input changed during execution");
    }
    return {
      ...checkResult(attempt.candidate.digest, check, result),
      image: checkImage,
      binding: launch.binding,
      launch: started,
      container,
      profile,
    };
  } finally {
    reconcileCheck(docker, id, owner, container);
  }
}

/** Reconciles only the recorded process, even when the candidate is no longer available. */
export function reconcileOwnedCheck(inputs: Admission, previous: CheckLaunch) {
  if (previous.binding.runId !== inputs.runId) {
    throw new Error("Prior check belongs to another run");
  }
  return reconcileCheck(
    checkDocker(inputs.directory, previous.docker),
    previous.binding.invocationId,
    launchOwner(previous),
    previous.container,
  );
}

/** Commits a launch before Docker I/O and reuses immediately committed receipts on replay. */
export async function verifyChecks(
  state: RunState,
  attempt: Attempt,
  required: readonly NamedCheck[],
  runtime: BudgetWriter,
  context: Context,
  prerequisite?: Attempt,
) {
  const inputs = state.admission;
  // A persisted owned process must be reconciled even if the candidate subsequently drifted.
  const previous = state.activeCheck;
  const prior = previous ? [...previous.prior] : [];
  if (previous) {
    const id = previous.binding.invocationId;
    const container = reconcileOwnedCheck(inputs, previous);
    const check = required.find((item) => item.name === previous.check.name);
    if (!check) {
      throw new Error("Prior check does not belong to the current phase");
    }
    requireLaunch(previous, attempt, check, inputs);
    prior.push({
      invocationId: id,
      container: container ?? previous.container ?? null,
      removed: container !== null,
    });
  }
  if (prerequisite) {
    requireCandidate(prerequisite);
  }
  for (const check of required) {
    requireCandidate(attempt);
    if (attempt.checks.some((receipt) => receipt.name === check.name)) {
      continue;
    }
    const recovering = state.activeCheck;
    if (recovering) {
      requireLaunch(recovering, attempt, check, inputs);
    }
    const launch: CheckLaunch = {
      binding: {
        ...invocation(inputs),
        ...(attempt.candidate.binding.taskId && { taskId: attempt.candidate.binding.taskId }),
        planDigest: attempt.candidate.binding.planDigest,
        planInvocationId: attempt.candidate.binding.planInvocationId,
        candidateInvocationId: attempt.candidate.binding.invocationId,
        candidateDigest: attempt.candidate.digest,
      },
      check,
      docker: recovering?.docker ?? dockerIdentity(inputs.directory),
      profile: checkProfile,
      prior: recovering ? prior : [],
    };
    await runtime.commit(async (tx) => {
      const current = await readTransactionalRun(tx, runtime.conversationId);
      if (artifactDigest(current.activeCheck ?? null) !== artifactDigest(recovering ?? null)) {
        throw new Error("Check launch ownership changed");
      }
      current.activeCheck = launch;
      await writeRun(tx, runtime.conversationId, current);
      return undefined;
    }, context);
    state.activeCheck = launch;
    const evidence = await observeCheck(inputs, state, attempt, launch, runtime, context);
    await runtime.commit(async (tx) => {
      const current = await readTransactionalRun(tx, runtime.conversationId);
      const target = current.attempts.find(
        (item) => item.candidate.binding.invocationId === launch.binding.candidateInvocationId,
      );
      if (
        artifactDigest(current.activeCheck ?? null) !== artifactDigest(evidence.launch) ||
        !target ||
        target.checks.some((item) => item.name === check.name)
      ) {
        throw new Error("Stale or duplicate check receipt");
      }
      target.checks.push(evidence);
      delete current.activeCheck;
      await writeRun(tx, runtime.conversationId, current);
      return undefined;
    }, context);
    attempt.checks.push(evidence);
    delete state.activeCheck;
  }
}
