import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { artifactDigest } from "./bindings.js";
import { git } from "./candidate.js";
import { draftCheck } from "./draft-probe.js";
import { ReservationStatus } from "./inference-budget.js";
import { ResponseKind } from "./request-draft.js";
import type { RequestReply } from "./request-owner.js";
import { revisitRequest } from "./request-start.js";
import { Role } from "./roles.js";
import type { StartRequest } from "./start-inputs.js";

/** An explicit developer decision, bound to one planning turn and the confirmed model. */
export type DraftApproval = {
  project: string;
  stateDir: string;
  id: string;
  reply: RequestReply & { approve: true };
  signal?: AbortSignal;
};

/** Derives the only authorized start from a completed request in its original native store. */
export async function approvedDelivery(
  { project, stateDir, id, reply, signal }: DraftApproval,
  context: Context,
) {
  signal?.throwIfAborted();
  const result = await revisitRequest(project, stateDir, id, reply, context);
  signal?.throwIfAborted();
  const { approved, turn, base, profile, model, budget, modelDigest } = result;
  if (
    !approved ||
    !turn ||
    turn.token !== reply.token ||
    !("path" in turn) ||
    turn.response.kind !== ResponseKind.Draft ||
    !turn.artifactDigest ||
    git(project, "rev-parse", "--verify", "HEAD").trim() !== base
  ) {
    throw new Error("Expected the approved draft and original commit");
  }
  const { reservations, proof, reservationsDigest, specRoot } = approved;
  const draft = turn.response;
  const check = draftCheck(draft);
  if (
    !check ||
    artifactDigest(check) !== proof.checkDigest ||
    proof.failures.length === 0 ||
    budget.held ||
    !budget.settled ||
    budget.remaining < 1 ||
    reservations.some(
      (r) =>
        r.role !== Role.Planner ||
        `${r.provider}/${r.model}` !== model ||
        (r.status !== ReservationStatus.Settled && r.status !== ReservationStatus.Released),
    ) ||
    !reservations.some(
      (r) =>
        r.invocationId === turn.invocationId &&
        r.sessionId === turn.sessionId &&
        r.status === ReservationStatus.Settled,
    )
  ) {
    throw new Error("Unavailable approved examples or planning budget");
  }
  const source = {
    runId: id,
    invocationId: turn.invocationId,
    artifactDigest: turn.artifactDigest,
    steps: draft.steps,
    readScope: [...new Set([...draft.files, ...draft.evidence])],
    proof,
    inheritedCount: reservations.length,
    reservationsDigest,
  };
  const request: StartRequest = {
    project,
    stateDir,
    specRoot,
    revision: base,
    change: draft.change,
    requestKey: `approved-draft/${id}`,
    profile,
    model,
    expectedModelDigest: modelDigest,
    maximumSubmissions: budget.maximumSubmissions,
    awaitRepairApproval: true,
    ...(signal && { closeSignal: signal }),
  };
  return { request, draft, check, source, reservations, path: join(stateDir, turn.path) };
}

/** The admission pins the reviewed steps, read scope, failing baseline and prior charges. */
export type DraftSource = Awaited<ReturnType<typeof approvedDelivery>>["source"];
