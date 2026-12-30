import { Input, ProcessTerminal, SelectList, Text, TuiMainScreen } from "@earendil-works/pi-tui";
import { operatorInput } from "./cli-controls.js";
import { runPrompt } from "./cli-prompt.js";
import type { OperatorInput } from "./operator-response.js";
import { PlanAction } from "./plan-choice.js";
import type { PlanRevision } from "./plan-revision.js";
import { safeLabel } from "./progress-activity.js";
import { attemptProgress } from "./progress-view.js";
import { inspectLocalRun } from "./start.js";
import { DecisionKind, RunStatus } from "./workflow-state.js";

/** Calls out any shortened or masked detail before the developer can act on it. */
function detail(value: string) {
  const label = safeLabel(value);
  return label === value ? label : `${label} [see private report]`;
}

/** The trusted inspection snapshot stays local to this prompt. */
type LocalReport = Awaited<ReturnType<typeof inspectLocalRun>>;

/** Separates the prerequisite and child evidence and explains the current decision boundary. */
function splitDetails(
  { prerequisite, child }: PlanRevision,
  steps: readonly string[],
  canApprove: boolean,
) {
  return [
    canApprove
      ? "Approve both tasks in order. A failed step stops delivery without Repair."
      : "Split proposal for inspection only. Stop is the only available decision.",
    `Prerequisite: ${detail(prerequisite.id)}`,
    ...prerequisite.checks.map((check) => `Check: ${detail(check)}`),
    ...prerequisite.scenarios.map((scenario) => `Scenario: ${detail(scenario)}`),
    ...steps.map((step, index) => `${index + 1}. ${detail(step)}`),
    `Child: ${detail(child.id)} | Source: ${detail(child.sourceTaskId)}`,
    ...child.dependsOn.map((id) => `Depends on: ${detail(id)}`),
    ...child.checks.map((check) => `Check: ${detail(check)}`),
    ...child.scenarios.map((scenario) => `Scenario: ${detail(scenario)}`),
    ...child.steps.map((step, index) => `${index + 1}. ${detail(step)}`),
  ];
}

/** Shows the original Plan and any earlier revision without exposing its signal token. */
function planDetails(report: LocalReport) {
  const accepted = report.plan?.accepted;
  if (!accepted) {
    throw new Error("Missing Plan evidence");
  }
  const previous = report.replan?.previousPlan?.accepted;
  return [
    `Plan for ${safeLabel(report.change)} | Task ${safeLabel(report.task)}`,
    `Run ${report.runId} | Base ${safeLabel(report.base)}`,
    `Plan ${safeLabel(accepted.digest)} | Invocation ${safeLabel(accepted.binding.invocationId)}`,
    `Requirements ${safeLabel(report.requirementsDigest)}`,
    ...(previous
      ? [
          `Previous Plan ${safeLabel(previous.digest)}`,
          ...previous.steps.map((step, index) => `Previous step ${index + 1}. ${detail(step)}`),
          "Revised Plan",
        ]
      : []),
    ...accepted.writeScope.map((path) => `Write scope: ${detail(path)}`),
    ...(accepted.revision
      ? splitDetails(
          accepted.revision,
          accepted.steps,
          report.pending?.kind === DecisionKind.Plan &&
            report.pending.choices.includes(PlanAction.Approve),
        )
      : [
          ...accepted.checks.map((check) => `Check: ${detail(check)}`),
          ...accepted.scenarios.map((scenario) => `Scenario: ${detail(scenario)}`),
          ...accepted.steps.map((step, index) => `${index + 1}. ${detail(step)}`),
        ]),
    "Inspect the private report for the full Plan if details are hidden or off screen.",
  ];
}

const diffPreviewLines = 24;
const diffIndentLimit = 32;

/** Bounds the patch preview and makes every omitted or masked detail explicit. */
function preview(diff: string) {
  const lines = diff.split("\n", diffPreviewLines + 1);
  const visible = lines.slice(0, diffPreviewLines).map((line) => {
    const marker = /^[+ -]/u.test(line) ? line.slice(0, 1) : "";
    const content = line.slice(marker.length);
    const indent = /^ */u.exec(content.slice(0, diffIndentLimit))?.[0] ?? "";
    return marker + indent + detail(content.slice(indent.length));
  });
  if (lines.length > diffPreviewLines) {
    visible.push("Diff shortened. See the private report.");
  }
  return visible;
}

/** Shows the two sealed attempts and B's mapped finding, never raw reviewer or runner output. */
function reviewDetails(report: LocalReport) {
  const { pending, attempts, budget, traversals, reviewHandoff } = report;
  const [first, second] = attempts;
  if (
    pending?.kind !== DecisionKind.Exhaustion ||
    !first ||
    !second ||
    !reviewHandoff ||
    second.candidate.digest !== pending.candidateDigest ||
    second.review?.receipt.invocationId !== pending.invocationId
  ) {
    throw new Error("Missing Review B evidence");
  }
  return [
    `Review B for ${detail(report.change)} | Task ${detail(report.task)}`,
    `Run ${report.runId} | Base ${detail(pending.base)}`,
    `Review invocation ${detail(pending.invocationId)} | Requirements ${detail(pending.requirementsDigest)}`,
    ...pending.scope.map((path) => `Write scope: ${detail(path)}`),
    `Candidate A: ${detail(first.candidate.digest)}`,
    `Candidate B: ${detail(second.candidate.digest)}`,
    ...attemptProgress(attempts, pending.scenarios),
    `Repair cause: ${detail(report.repairCause?.kind ?? "unknown")}`,
    `Scenario ID: ${detail(reviewHandoff.scenarioId)}`,
    `Repair spent: ${report.repairs} | Traversals left: ${traversals.run.remaining} | Submissions left: ${budget.remaining}`,
    "Stop leaves B unverified. Replan, when offered, proposes steps only.",
    "Candidate B diff:",
    ...preview(second.candidate.diff),
    "See the private report for the full diff, finding and any hidden or off-screen evidence.",
  ];
}

/** Releases the owner before prompting. The chosen response goes through normal resume validation. */
export async function reviewDecision(stateDir: string, runId: string, exhaustion: boolean) {
  if (!(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)) {
    const flag = exhaustion ? "--review-exhaustion" : "--review-plan";
    throw new Error(`${flag} requires a terminal. Use --decision for unattended responses`);
  }
  const report = await inspectLocalRun(stateDir, runId);
  const { pending } = report;
  const kind = exhaustion ? DecisionKind.Exhaustion : DecisionKind.Plan;
  if (
    report.status !== RunStatus.Waiting ||
    pending?.kind !== kind ||
    report.decisions.some((item) => item.token === pending.token)
  ) {
    throw new Error(
      exhaustion
        ? "No pending Review B to inspect. Inspect the local report"
        : "No pending Plan to review. Inspect the local report",
    );
  }
  const details = exhaustion ? reviewDetails(report) : planDetails(report);
  details.push("Up/down to select | Enter to review the choice | Esc to cancel");
  const ui = new TuiMainScreen(new ProcessTerminal());
  const choice = Promise.withResolvers<OperatorInput | undefined>();
  const identity = (text: string) => text;
  const list = new SelectList(
    pending.choices.map((action) => ({ value: action, label: action })),
    pending.choices.length,
    {
      selectedPrefix: identity,
      selectedText: identity,
      description: identity,
      scrollInfo: identity,
      noMatch: identity,
    },
  );
  const cancel = () => choice.resolve(undefined);
  list.onCancel = cancel;
  list.onSelect = ({ value }) => {
    const input = new Input({ prompt: `${value} | Feedback (optional, Enter to confirm): ` });
    input.onEscape = cancel;
    input.onSubmit = (text) =>
      choice.resolve(operatorInput(`${value}:${pending.token}`, text || undefined));
    ui.addChild(input);
    ui.setFocus(input);
    ui.renderNow();
  };
  ui.addChild(new Text(details.join("\n"), 0, 0));
  ui.addChild(list);
  ui.setFocus(list);
  return runPrompt(ui, choice);
}
