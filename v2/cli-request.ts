import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { implementationHint } from "./cli-draft.js";
import { stateDirectory } from "./cli-history.js";
import { displayedRoute, profileHint } from "./cli-provider.js";
import { deliveryCommand } from "./cli-report.js";
import { currentProject } from "./cli-root.js";
import { planningSubmissionLimit, revisitRequest, startRequest } from "./request-start.js";
import { implementDraft } from "./start.js";

const optionKind = "option";
const blockedRequest = "blocked";
const approvedRequest = "approved";
const pendingApproval = "approving";
const usage =
  "Use start --request <description> or start --continue-request <UUID> [--turn <token> (--answer <text> | --approve)].";

/** A new request cannot include a decision. On return, approval and feedback are exclusive. */
function requestOptions(args: string[]) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      request: { type: "string" },
      "continue-request": { type: "string" },
      "request-key": { type: "string" },
      "max-submissions": { type: "string" },
      "private-setup": { type: "boolean" },
      turn: { type: "string" },
      answer: { type: "string" },
      approve: { type: "boolean" },
    },
  });
  const returning = values["continue-request"] !== undefined;
  const previous = new Set<string>();
  for (const token of tokens) {
    if (
      token.kind !== optionKind ||
      previous.has(token.name) ||
      returning !== ["continue-request", "answer", "turn", "approve"].includes(token.name)
    ) {
      throw new Error(usage);
    }
    previous.add(token.name);
  }
  if (
    (values.turn === undefined) !== (values.answer === undefined && !values.approve) ||
    (values.approve && values.answer !== undefined)
  ) {
    throw new Error(usage);
  }
  const limit = Number(values["max-submissions"] ?? planningSubmissionLimit);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error(usage);
  }
  return { ...values, limit };
}

/** Returns only the current question or draft, without profiles, prior answers or raw file reads. */
function output(result: Awaited<ReturnType<typeof startRequest>>) {
  const { runId, base, turn, ready, budget } = result;
  const approved = Boolean(turn?.approval);
  let status = approved ? pendingApproval : blockedRequest;
  if (result.approved) {
    status = approvedRequest;
  }
  if (!ready && !approved) {
    process.exitCode = 1;
  }
  console.log(
    JSON.stringify(
      {
        runId,
        base,
        budget,
        status: ready ? turn?.response.kind : status,
        response: turn?.response,
        ...(turn && "path" in turn && { draft: turn.path }),
        ...((ready || approved) &&
          budget.remaining > 0 &&
          !process.stdout.isTTY && { token: turn?.token }),
      },
      null,
      2,
    ),
  );
}

/** Unattended planning and approval require the same loopback model. Inspection needs no access. */
export async function requestCommand(args: string[]) {
  let hint = usage;
  try {
    const options = requestOptions(args);
    hint =
      "Run inside the selected Git project with a committed revision and external state directory.";
    const { project, base, specRoot } = currentProject();
    const id = options["continue-request"];
    if (
      process.stdin.isTTY &&
      process.stdout.isTTY &&
      process.stderr.isTTY &&
      options.turn === undefined
    ) {
      const { describe } = await import("./cli-new-request.js");
      return await describe(
        { project, base, specRoot },
        {
          ...(options.request !== undefined && { request: options.request }),
          ...(options["request-key"] !== undefined && { key: options["request-key"] }),
          ...(id !== undefined && { id }),
          limit: options.limit,
        },
      );
    }
    const stateDir = stateDirectory(project);
    if (id !== undefined && options.turn === undefined) {
      return output(await revisitRequest(project, stateDir, id));
    }
    if (!id && !specRoot && !options["private-setup"]) {
      console.error("No OpenSpec root. Add --private-setup to draft only in private state.");
      process.exitCode = 1;
      return;
    }
    hint = profileHint;
    const { AGENTIC_SDLC_PI_PROFILE: profile, AGENTIC_SDLC_PI_MODEL: model } = process.env;
    if (!profile || !model) {
      throw new Error(hint);
    }
    const route = await displayedRoute(project, profile, model);
    hint =
      "Cannot plan this request. Check the text, selected commit, model, budget and request key.";
    if (id && options.turn && options.approve) {
      try {
        const reply = {
          token: options.turn,
          model,
          modelDigest: route.expectedModelDigest,
          profile: route.profile,
          approve: true as const,
        };
        return await deliveryCommand(
          (context) => implementDraft({ project, stateDir, id, reply }, context),
          false,
        );
      } catch (error) {
        hint = implementationHint(error);
        throw error;
      }
    }
    if (id !== undefined && options.turn !== undefined && options.answer !== undefined) {
      hint = "Check the current request, revision, turn and remaining submissions.";
      const saved = await revisitRequest(project, stateDir, id);
      if (saved.base !== base) {
        throw new Error(hint);
      }
      return output(
        await revisitRequest(project, stateDir, id, {
          token: options.turn,
          feedback: options.answer,
          model,
          profile: route.profile,
          modelDigest: route.expectedModelDigest,
        }),
      );
    }
    if (options.request === undefined) {
      throw new Error(usage);
    }
    return output(
      await startRequest({
        project,
        stateDir,
        revision: base,
        specRoot: specRoot ?? "openspec",
        request: options.request,
        maximumSubmissions: options.limit,
        requestKey: options["request-key"] ?? randomUUID(),
        ...route,
      }),
    );
  } catch {
    console.error(hint);
    process.exitCode = 1;
  }
}
