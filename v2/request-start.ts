import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { artifactDigest } from "./bindings.js";
import { checkout, digest } from "./candidate.js";
import { requestText } from "./request-draft.js";
import { ownRequest, type RequestReply, requestChange } from "./request-owner.js";
import { reserveStart } from "./start-catalog.js";
import { outside, requireRunId, resolveStart, type StartRequest } from "./start-inputs.js";

export const planningSubmissionLimit = 14;

/** Only the displayed read-only route and an external state directory can start a request. */
type NewRequest = Required<
  Pick<
    StartRequest,
    | "project"
    | "specRoot"
    | "revision"
    | "profile"
    | "model"
    | "stateDir"
    | "maximumSubmissions"
    | "requestKey"
    | "expectedModelDigest"
  >
> & { request: string };

/** Reuses normal start identity and pins the request without copying its text into the catalog. */
export async function startRequest(input: NewRequest, context: Context = BACKGROUND_CONTEXT) {
  const request = requestText(input.request);
  const { identity, stateDir, base, model, profile, endpoint, modelDigest, maximumSubmissions } =
    await resolveStart({ ...input, change: requestChange });
  const { project, specRoot } = identity;
  if (!outside(project, profile)) {
    throw new Error("Expected an external Pi profile");
  }
  const { runId } = await reserveStart(stateDir, {
    ...identity,
    fingerprint: artifactDigest({ start: identity.fingerprint, request }),
  });
  return ownRequest(project, stateDir, runId, context, undefined, (directory) => {
    const root = join(directory, randomUUID());
    checkout(project, root, base);
    return {
      runId,
      directory,
      project,
      specRoot,
      root,
      base,
      original: digest(root),
      request,
      model,
      profile,
      endpoint,
      modelDigest,
      maximumSubmissions,
    };
  });
}

/** Inspection is read-only. Sending a bound answer explicitly resumes the original native task. */
export async function revisitRequest(
  project: string,
  stateDir: string,
  runId: string,
  reply?: RequestReply,
  context: Context = BACKGROUND_CONTEXT,
) {
  requireRunId(runId);
  return ownRequest(realpathSync(project), realpathSync(stateDir), runId, context, reply);
}
