import { chatGPTHint } from "./chatgpt.js";
import { pickRow } from "./cli-picker.js";
import { controlledDelivery } from "./cli-project.js";
import { displayedRoute } from "./cli-provider.js";
import { baselineFailed, checkRequired } from "./draft-baseline.js";
import { chatGPTSelection, hostedHint } from "./hosted-provider.js";
import { safeLabel } from "./progress-activity.js";
import { type RequestDraft, ResponseKind } from "./request-draft.js";
import type { startRequest } from "./request-start.js";
import { implementDraft } from "./start.js";

const allowed = new Set([
  checkRequired,
  baselineFailed,
  chatGPTHint,
  hostedHint,
  "Saved draft changed",
  "Draft conflicts with existing project policy, change or source",
  "Expected one eligible low or medium risk module",
  "Revision changed",
  "Expected the approved draft and original commit",
]);

/** Keep untrusted Git, Docker, task and provider diagnostics out of the prompt. */
export function implementationHint(error: unknown) {
  return error instanceof Error && allowed.has(error.message)
    ? error.message
    : "Cannot implement this draft. Check the current turn, commit, original provider, remaining budget and local Docker image.";
}

const Choice = {
  Save: "Save and exit",
  Review: "Review implementation",
  Approve: "Approve and implement",
  Cancel: "Cancel",
  Retrieve: "Retrieve delivery",
} as const;

/** Shows the exact reviewed literals or points to the private artifact for any masked detail. */
export function showProbe(draft: RequestDraft) {
  const probe = draft.probe;
  if (!probe || draft.files.length !== 1) {
    console.log(
      "For implementation, revise to include examples for one exported JS or TS function.",
    );
    return;
  }
  const display = (value: string) =>
    safeLabel(value) === value ? value : "[see private tasks.md]";
  console.log(`Regression | ${display(probe.file)} | ${display(probe.exportName)}`);
  for (const { args, expected } of probe.cases) {
    console.log(`  ${display(JSON.stringify(args))} -> ${display(JSON.stringify(expected))}`);
  }
}

/** Leaves the non-spending option first. Only a second explicit selection releases delivery.
 * Returns true only to open the original feedback editor.
 */
export async function chooseDraft(
  project: string,
  stateDir: string,
  result: Awaited<ReturnType<typeof startRequest>>,
  feedback: string,
  hosted: boolean,
) {
  const { model, turn, budget, base, runId: id } = result;
  if (!turn) {
    return false;
  }
  const paid = chatGPTSelection(model) ? "ChatGPT plan" : "paid API key";
  const billing = hosted ? paid : "loopback";
  const title = turn.approval
    ? "This turn is already approved"
    : `${feedback} sends feedback to ${safeLabel(model)} (${billing})`;
  const options: string[] = [Choice.Save];
  if (!turn.approval) {
    options.push(feedback);
  }
  if (
    turn.response.kind === ResponseKind.Draft &&
    turn.response.probe &&
    turn.response.files.length === 1
  ) {
    options.push(Choice.Review);
  }
  const choice = await pickRow(
    `Saved privately | ${title}`,
    options.map((value) => ({ value, label: value })),
    new Set(options),
    "chooses",
  );
  if (choice !== Choice.Review) {
    return choice === feedback;
  }
  const action = turn.approval ? Choice.Retrieve : Choice.Approve;
  const choices = [Choice.Cancel, action];
  const selected = await pickRow(
    `Confirm isolated implementation | ${base}\n${safeLabel(model)} | ${billing} | up to ${budget.remaining} more submissions\nVerify in Docker, edit a private copy and review. No merge.`,
    choices.map((value) => ({ value, label: value })),
    new Set(choices),
    "chooses",
  );
  if (selected !== action) {
    return false;
  }
  try {
    const route = await displayedRoute(project, result.profile, model, hosted);
    const reply = {
      approve: true as const,
      token: turn.token,
      model,
      modelDigest: route.expectedModelDigest,
      profile: route.profile,
    };
    console.error("Checking the approved draft and original regression in Docker.");
    await controlledDelivery((context, signal) =>
      implementDraft({ project, stateDir, id, reply, signal }, context),
    );
  } catch (error) {
    console.error(implementationHint(error));
    process.exitCode = 1;
  }
  return false;
}
