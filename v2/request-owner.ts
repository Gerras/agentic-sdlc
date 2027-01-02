import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { artifactDigest } from "./bindings.js";
import { requireWorkspaceDigest } from "./candidate.js";
import { baseline, checkRequired } from "./draft-baseline.js";
import { TaskOutcomeStatus, TaskOwner, TaskStatus } from "./durable-contract.js";
import { databaseFile } from "./durable-host.js";
import { openRunStorage } from "./durable-storage.js";
import { durableActivity } from "./durable-wake.js";
import { Budget, readBudget } from "./inference-budget.js";
import { requireHostedAccess } from "./pi-model.js";
import { ResponseKind, requestText } from "./request-draft.js";
import {
  RequestDoc,
  type RequestInput,
  RequestTask,
  requestKind,
  requestVersion,
  responseDigest,
  turnToken,
} from "./request-task.js";
import { attachStart, findStart } from "./start-catalog.js";
import { outside } from "./start-inputs.js";
import { OperatorDecision } from "./workflow-state.js";

export const requestChange = ":request";

/** A bound response authorizes either a new planning turn or the exact current proposal. */
export type RequestReply = {
  token: string;
  model: string;
  modelDigest: string;
  profile: string;
} & ({ feedback: string; approve?: never } | { approve: true; feedback?: never });

/** Owns exactly one native store, attaching its immutable input before any inference. */
export async function ownRequest(
  project: string,
  stateDir: string,
  runId: string,
  context: Context,
  reply?: RequestReply,
  prepare?: (directory: string) => RequestInput,
) {
  const reserved = await findStart(stateDir, runId);
  const directory = join(stateDir, runId);
  const file = join(directory, databaseFile);
  if (
    reserved.change !== requestChange ||
    reserved.project !== project ||
    !outside(project, stateDir) ||
    ((!prepare || reserved.storeIdentity) && !existsSync(file))
  ) {
    throw new Error("Unavailable planning request");
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (realpathSync(directory) !== directory) {
    throw new Error("Planning directory changed");
  }
  const registry = createRegistry();
  registry.install(defineExtension({ name: requestKind, tasks: [RequestTask] }));
  const activity = durableActivity();
  const storage = await openRunStorage(file);
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry, onWake: activity.onWake },
    context,
  ).catch(async (error: unknown) => {
    await storage.close(context);
    throw error;
  });
  try {
    const root = await harness.root(context);
    const prior = await harness.snapshot(RequestDoc, root.id, context);
    const reservation = await findStart(stateDir, runId);
    let advance = false;
    if (!prior?.id) {
      if (!prepare || reservation.storeIdentity) {
        throw new Error("Missing native planning task");
      }
      const input = prepare(directory);
      await root.commit(async (tx) => {
        const doc = await tx.doc(RequestDoc, root.id);
        (await tx.doc(Budget, root.id)).maximumSubmissions = input.maximumSubmissions;
        doc.id = await tx.createTask(RequestTask, input, {
          ownership: { kind: TaskOwner.Conversation },
        });
      }, context);
      advance = true;
    }
    const id = (await harness.snapshot(RequestDoc, root.id, context))?.id;
    const task = id && (await harness.getTask(id, context));
    const input = task?.input;
    if (
      !task ||
      task.kind !== requestKind ||
      task.owner !== undefined ||
      task.version !== requestVersion ||
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      input.runId !== runId ||
      input.directory !== directory ||
      input.project !== project ||
      input.specRoot !== reservation.specRoot ||
      typeof input.root !== "string" ||
      typeof input.original !== "string" ||
      typeof input.base !== "string" ||
      typeof input.model !== "string" ||
      typeof input.profile !== "string" ||
      typeof input.modelDigest !== "string"
    ) {
      throw new Error("Invalid native request");
    }
    await attachStart(stateDir, reservation, artifactDigest(input));
    const { model, profile, modelDigest, base } = input;
    const before = await readBudget(harness, root.id, context);
    if (before.maximumSubmissions !== input.maximumSubmissions) {
      throw new Error("Changed request budget");
    }
    const inspect = async () => {
      const turn = (await harness.snapshot(RequestDoc, root.id, context))?.turns.at(-1);
      if (turn && turn.token !== turnToken(runId, turn)) {
        throw new Error("Planning turn changed");
      }
      if (turn?.response.kind === ResponseKind.Draft) {
        const path = join("drafts", turn.invocationId, "openspec", "changes", turn.response.change);
        requireWorkspaceDigest(
          join(directory, path),
          turn.artifactDigest ?? "",
          "Saved draft changed",
        );
        return { ...turn, path: join(runId, path) };
      }
      return turn;
    };
    if (reply) {
      const turn = await inspect();
      const feedback = reply.approve ? null : requestText(reply.feedback);
      if (
        !turn ||
        turn.token !== reply.token ||
        reply.model !== model ||
        reply.modelDigest !== modelDigest ||
        reply.profile !== profile ||
        (!reply.approve && (turn.approval || task.state.status === TaskStatus.Terminal)) ||
        before.remaining < 1 ||
        before.held > 0
      ) {
        throw new Error("Planning feedback is stale or unavailable");
      }
      await requireHostedAccess({ model, profile, modelDigest });
      let approval = turn.approval;
      if (reply.approve && !approval) {
        if (
          turn.response.kind !== ResponseKind.Draft ||
          !("path" in turn) ||
          !turn.artifactDigest ||
          turn.feedback !== null ||
          task.state.status !== TaskStatus.Sleeping
        ) {
          throw new Error(checkRequired);
        }
        const proof = await baseline(
          turn.response,
          {
            project,
            directory,
            base,
            original: input.original,
            root: input.root,
            specRoot: reservation.specRoot,
            seal: turn.artifactDigest,
            path: join(stateDir, turn.path),
          },
          turn.token,
        );
        approval = { proof, reservationsDigest: artifactDigest(before.reservations) };
      }
      await root.commit(async (tx) => {
        const current = (await tx.doc(RequestDoc, root.id)).turns.at(-1);
        if (
          !current ||
          current.token !== reply.token ||
          turnToken(runId, current) !== current.token ||
          (current.feedback !== null && current.feedback !== feedback)
        ) {
          throw new Error("Conflicting planning feedback");
        }
        if (current.feedback === null && !current.approval) {
          if (approval) {
            current.approval = approval;
          }
          current.feedback = feedback;
          const result = await tx.signal(id, OperatorDecision, current.token, {
            token: responseDigest(runId, current),
          });
          if (result !== "delivered") {
            throw new Error("Planning feedback was refused");
          }
        }
      }, context);
      advance = task.state.status !== TaskStatus.Terminal;
    }
    if (advance) {
      await activity.resumeUntilParked(harness);
    }
    const turn = await inspect();
    const { remaining, held, settled, maximumSubmissions, reservations } = await readBudget(
      harness,
      root.id,
      context,
    );
    const state = (await harness.getTask(id, context))?.state;
    const ready =
      turn?.feedback === null && !turn.approval && state?.status === TaskStatus.Sleeping;
    const approval = turn?.approval;
    const completed =
      state?.status === TaskStatus.Terminal && state.outcome.status === TaskOutcomeStatus.Completed;
    if (
      completed &&
      (!approval ||
        !turn ||
        state.outcome.result !== responseDigest(runId, turn) ||
        approval.reservationsDigest !== artifactDigest(reservations))
    ) {
      throw new Error("Draft approval changed");
    }
    return {
      runId,
      base,
      model,
      modelDigest,
      profile,
      turn,
      ready,
      ...(completed &&
        approval && { approved: { ...approval, reservations, specRoot: reservation.specRoot } }),
      budget: { remaining, held, settled, maximumSubmissions },
    };
  } finally {
    await harness.close(context);
  }
}
