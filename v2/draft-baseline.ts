import { randomUUID } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { join } from "node:path";
import { artifactDigest } from "./bindings.js";
import { git, requireWorkspaceDigest } from "./candidate.js";
import { CheckOutcome, checkResult } from "./check.js";
import { createCheck, executeCheck, inspectCheck } from "./check-container.js";
import { checkDocker, dockerIdentity, reconcileCheck } from "./check-docker.js";
import { stageCheck } from "./check-input.js";
import { ObservationKind } from "./check-observations.js";
import { draftCheck, stageProbe } from "./draft-probe.js";
import { registeredTask } from "./draft-task.js";
import type { RequestDraft } from "./request-draft.js";

const ownerPrefixLength = 32;
export const checkRequired = "A runnable regression example is required. Revise the draft.";
export const baselineFailed =
  "The examples must reproduce the bug on the original commit. Check the expected values, module and Docker image.";

/** An approval needs a genuine, independently observed regression on the pinned source. */
export async function baseline(
  draft: RequestDraft,
  input: Parameters<typeof registeredTask>[0] & { project: string; original: string },
  token: string,
) {
  const { project, root, original, directory, base } = input;
  const check = draftCheck(draft);
  if (!check) {
    throw new Error(checkRequired);
  }
  const unchanged = () => {
    if (git(project, "rev-parse", "--verify", "HEAD").trim() !== base) {
      throw new Error("Revision changed");
    }
    requireWorkspaceDigest(root, original, "Original project changed");
  };
  unchanged();
  const { requirementsDigest } = await registeredTask(input, draft, check);
  const owner = artifactDigest({ token, original, check });
  const id = owner.slice(0, ownerPrefixLength);
  const docker = checkDocker(directory, dockerIdentity(directory));
  reconcileCheck(docker, id, owner);
  using scratch = mkdtempDisposableSync(join(directory, "baseline-"));
  const staged = stageCheck({ root, candidate: { digest: original } }, scratch.path, randomUUID());
  const remove = stageProbe(staged, check);
  let container: string | undefined;
  try {
    container = createCheck(docker, id, owner, staged, check.file);
    const profile = inspectCheck(docker, container, staged, check.file);
    const result = await executeCheck(docker, container, new AbortController().signal);
    remove();
    requireWorkspaceDigest(staged, original, "Original check input changed");
    unchanged();
    const observed = checkResult(original, check, result);
    if (observed.outcome !== CheckOutcome.AssertionFailed || !observed.observations) {
      throw new Error(baselineFailed);
    }
    const failures = observed.observations
      .filter((o) => o.kind === ObservationKind.Test)
      .flatMap((o, i) => (o.passed ? [] : [i + 1]));
    return {
      original,
      requirementsDigest,
      checkDigest: artifactDigest(check),
      imageId: profile.imageId,
      failures,
      resultDigest: artifactDigest(observed),
    };
  } finally {
    reconcileCheck(docker, id, owner, container);
  }
}
