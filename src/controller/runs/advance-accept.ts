import { isDeepStrictEqual } from "node:util";
import { fixtureExportPath, fixtureExportRepair } from "../../adapters/fixture-implementer.js";
import type { ImplementEdit } from "../../adapters/implement-role.js";
import { RoleOutcomeKind } from "../../adapters/role-adapter.js";
import {
  fixtureCheckEngine,
  fixtureCheckId,
  fixtureCheckImage,
  repairedCandidateCheck,
} from "../../runner/fixture-check.js";
import {
  AcquireOutcomeKind,
  type RunRecord,
  type RunStore,
  type StageCompletion,
} from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import type { ReadyIntakeTask } from "../intake/tasks.js";
import { PolicyStage } from "../policy/routing.js";
import { prepareAcceptance, readAcceptance } from "./acceptance-artifact.js";
import { maxFixtureFailures } from "./fixture-retry.js";
import { digestBytes } from "./manifest-digest.js";
import { ResumeTransition } from "./resume-transition.js";
import { bindFixtureGrant } from "./run-policy.js";
import { abandonedRunOwner, localRunOwner } from "./run-writer-lock.js";
import { settleFixtureAttempt } from "./settle-fixture-attempt.js";

/** Reads the Verify grant only when the observed check still matches the required fixture. */
function currentCheckGrant(bytes: Uint8Array) {
  const evidence: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
  if (
    !isRecord(evidence) ||
    evidence.check !== fixtureCheckId ||
    !isDeepStrictEqual(evidence.definition, {
      file: repairedCandidateCheck.file,
      digest: digestBytes(repairedCandidateCheck.source),
    }) ||
    !isDeepStrictEqual(evidence.runner, { engine: fixtureCheckEngine, image: fixtureCheckImage }) ||
    typeof evidence.policyDigest !== "string"
  ) {
    return undefined;
  }
  return evidence.policyDigest;
}

/** Carries the revalidated Review handoff and the candidate and check already validated on resume. */
type AcceptanceInput = {
  readonly review: StageCompletion;
  readonly edit: ImplementEdit;
  readonly task: ReadyIntakeTask;
  readonly checkBytes: Uint8Array;
  readonly repaired: boolean;
};

/** Commits one fixture acceptance with the current grant, or recovers the committed decision. */
export async function advanceAccept(
  store: RunStore,
  run: RunRecord,
  { review, edit, task, checkBytes, repaired }: AcceptanceInput,
  signal?: AbortSignal,
): Promise<ResumeTransition> {
  const invocation = review.successor;
  const reviewAttemptId = review.result.attemptId;
  const saved = await store.stages.findAcceptance(run.runId);
  if (saved !== undefined) {
    if (
      !isDeepStrictEqual(saved.invocation, invocation) ||
      saved.reviewAttemptId !== reviewAttemptId
    ) {
      throw new Error("Stored Accept decision does not follow the verified Review handoff");
    }
    readAcceptance(run, saved);
    return ResumeTransition.Finished;
  }

  const evidenceGrant = currentCheckGrant(checkBytes);
  if (
    !repaired ||
    edit.path !== fixtureExportPath ||
    edit.contents !== fixtureExportRepair ||
    evidenceGrant === undefined
  ) {
    return ResumeTransition.Blocked;
  }

  /** Checks current Accept authority and requires the grant under which B was verified. */
  const readGrant = (current: RunRecord) => {
    const grant = bindFixtureGrant(current, task, PolicyStage.Accept);
    return grant === evidenceGrant ? grant : undefined;
  };
  const acquired = await store.stages.acquireDeliverySuccessor(
    invocation,
    localRunOwner(),
    abandonedRunOwner(run.lease),
    readGrant,
    maxFixtureFailures,
  );
  if (acquired.kind !== AcquireOutcomeKind.Acquired) {
    return acquired.kind;
  }
  const { lease } = acquired;
  return settleFixtureAttempt(
    store,
    lease,
    {
      /** Builds the terminal receipt using the sealed inputs already checked by the controller. */
      async invoke() {
        return {
          kind: RoleOutcomeKind.Succeeded,
          completion: prepareAcceptance(run, invocation, reviewAttemptId),
        };
      },
      /** Persists the receipt under the current grant before report or patch publication. */
      accept(completion) {
        return store.stages.completeDeliverySuccessor(lease, completion, readGrant);
      },
    },
    signal,
  );
}
