import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { defineDoc, defineTask, type TaskId } from "@earendil-works/pi-durable";
import { artifactDigest } from "./bindings.js";
import { requireWorkspaceDigest } from "./candidate.js";
import { discoveryFiles } from "./discovery.js";
import type { baseline } from "./draft-baseline.js";
import { SignalKind, TaskOutcomeStatus, TaskStatus } from "./durable-contract.js";
import { budgetAccess } from "./inference-access.js";
import { Budget, ReservationStatus, readBudget } from "./inference-budget.js";
import { inferenceEndpoint } from "./inference-transport.js";
import { invokeRole } from "./invoke.js";
import { routeDigest } from "./pi-model.js";
import { draftArtifacts } from "./request-artifacts.js";
import { discoveryPrompt, parseDiscovery, ResponseKind } from "./request-draft.js";
import { roleActivityKey } from "./role-activity.js";
import { initializePi, Role } from "./roles.js";
import { OperatorDecision } from "./workflow-state.js";

/** The private planner has an immutable input before a mapped OpenSpec task exists. */
export type RequestInput = {
  runId: string;
  directory: string;
  project: string;
  specRoot: string;
  base: string;
  root: string;
  original: string;
  model: string;
  profile: string;
  endpoint: string;
  modelDigest: string;
  request: string;
  maximumSubmissions: number;
};

/** The response and any developer feedback stay in the owning Pi conversation. */
export type PlanningTurn = {
  invocationId: string;
  sessionId: string;
  response: ReturnType<typeof parseDiscovery>;
  artifactDigest: string | null;
  token: string;
  feedback: string | null;
  approval?: { proof: Awaited<ReturnType<typeof baseline>>; reservationsDigest: string };
};

export const requestKind = "sdlc.request";
export const requestVersion = 1;
export const RequestDoc = defineDoc<{
  id: TaskId<string> | null;
  turns: PlanningTurn[];
}>({
  kind: requestKind,
  version: requestVersion,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ id: null, turns: [] }),
  checkpointWhen: () => true,
});

/** Binds a response to this specific draft, producer and run. */
export function responseDigest(runId: string, turn: PlanningTurn) {
  const {
    invocationId,
    sessionId,
    response,
    artifactDigest: seal,
    token,
    feedback,
    approval,
  } = turn;
  return artifactDigest({
    runId,
    invocationId,
    sessionId,
    response,
    artifactDigest: seal,
    token,
    feedback,
    approval,
  });
}

/** Recomputes the private revision token before showing or answering a stored proposal. */
export function turnToken(runId: string, turn: Omit<PlanningTurn, "token" | "feedback">) {
  const { invocationId, sessionId, response, artifactDigest: seal } = turn;
  return artifactDigest({ runId, invocationId, sessionId, response, seal });
}

/** Each explicit follow-up has a fresh Pi session and invocation under the original budget. */
type PlanningPhase =
  | { phase: "explore"; invocationId: string }
  | { phase: "feedback"; token: string };

export const RequestTask = defineTask<RequestInput, PlanningPhase, string>({
  name: requestKind,
  version: requestVersion,
  initial: () => ({ phase: "explore", invocationId: randomUUID() }),
  phases: {
    explore: async (task, runtime, context) => {
      const { invocationId } = task.state.checkpoint;
      const input = task.input;
      const { root, original, model, profile, endpoint, base, specRoot, directory } = input;
      const doc = await runtime.snapshot(RequestDoc, runtime.conversationId, context);
      const current = await readBudget(runtime, runtime.conversationId, context);
      if (
        doc?.id !== task.id ||
        current.maximumSubmissions !== input.maximumSubmissions ||
        current.remaining < 1 ||
        current.reservations.some(
          (r) => r.invocationId === invocationId && r.status !== ReservationStatus.Released,
        )
      ) {
        throw new Error("No safe planning dispatch remains");
      }
      requireWorkspaceDigest(root, original, "Request workspace changed");
      const files = discoveryFiles(root, base, specRoot);
      const pi = await initializePi(profile, model);
      if (
        routeDigest(pi.model) !== input.modelDigest ||
        inferenceEndpoint(pi.model.baseUrl) !== endpoint
      ) {
        throw new Error("Planning route changed");
      }
      const activity = context.value(roleActivityKey);
      const receipt = await invokeRole(
        {
          root,
          project: input.project,
          directory,
          pi,
          endpoint,
          protectedPaths: [],
          budget: budgetAccess(runtime, context),
          discoveryFiles: files,
          ...(activity && { activity }),
        },
        root,
        Role.Planner,
        [],
        invocationId,
        discoveryPrompt(
          input.request,
          doc.turns.map(({ response, feedback }) => ({ response, feedback })),
        ),
      );
      requireWorkspaceDigest(root, original, "Request workspace changed");
      const response = parseDiscovery(receipt, files, specRoot);
      const seal =
        response.kind === ResponseKind.Draft
          ? await draftArtifacts(join(directory, "drafts", invocationId), response)
          : null;
      const turn = { invocationId, sessionId: receipt.sessionId, response, artifactDigest: seal };
      const token = turnToken(input.runId, turn);
      await runtime.commit(async (tx) => {
        const saved = await tx.doc(RequestDoc, runtime.conversationId);
        saved.turns.push({
          ...turn,
          token,
          feedback: null,
        });
        return {
          status: TaskStatus.Sleeping,
          signals: [OperatorDecision.key(token)],
          checkpoint: { phase: "feedback", token },
        };
      }, context);
    },
    feedback: async (task, runtime, context) => {
      const { token } = task.state.checkpoint;
      const signal = await runtime.readSignal(OperatorDecision, token, context);
      await runtime.commit(async (tx) => {
        const turn = (await tx.doc(RequestDoc, runtime.conversationId)).turns.at(-1);
        if (
          !turn ||
          (!turn.feedback && !turn.approval) ||
          turn.token !== turnToken(task.input.runId, turn) ||
          turn.token !== token ||
          signal?.kind !== SignalKind.Value ||
          signal.value.token !== responseDigest(task.input.runId, turn)
        ) {
          throw new Error("Missing or stale planning feedback");
        }
        if (turn.approval) {
          const budget = await tx.doc(Budget, runtime.conversationId);
          if (
            turn.feedback !== null ||
            turn.approval.reservationsDigest !== artifactDigest(budget.reservations)
          ) {
            throw new Error("Conflicting draft approval");
          }
          return {
            status: TaskStatus.Terminal,
            outcome: { status: TaskOutcomeStatus.Completed, result: signal.value.token },
          };
        }
        return {
          status: TaskStatus.Running,
          checkpoint: { phase: "explore", invocationId: randomUUID() },
        };
      }, context);
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: TaskStatus.Terminal, outcome: { status: TaskOutcomeStatus.Aborted } }),
      context,
    );
  },
});
