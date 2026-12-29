import { Input, ProcessTerminal, SelectList, Text, TuiMainScreen } from "@earendil-works/pi-tui";
import { operatorInput } from "./cli-controls.js";
import { runPrompt } from "./cli-prompt.js";
import type { OperatorInput } from "./operator-response.js";
import { safeLabel } from "./progress-activity.js";
import { inspectLocalRun } from "./start.js";
import { DecisionKind, RunStatus } from "./workflow-state.js";

/** Calls out any shortened or masked detail before the developer can act on it. */
function detail(value: string) {
  const label = safeLabel(value);
  return label === value ? label : `${label} [see private report]`;
}

/** Shows a pending Plan without retaining the owner or exposing the private signal token. */
export async function reviewPlan(stateDir: string, runId: string) {
  if (!(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)) {
    throw new Error("--review-plan requires a terminal. Use --decision for unattended responses");
  }
  const report = await inspectLocalRun(stateDir, runId);
  const { pending, plan } = report;
  if (
    report.status !== RunStatus.Waiting ||
    pending?.kind !== DecisionKind.Plan ||
    !plan ||
    report.decisions.some((item) => item.token === pending.token)
  ) {
    throw new Error("No pending Plan to review. Inspect the local report");
  }
  const { accepted } = plan;
  const previous = report.replan?.previousPlan?.accepted;
  const details = [
    `Plan for ${safeLabel(report.change)} | Task ${safeLabel(report.task)}`,
    `Run ${runId} | Base ${safeLabel(report.base)}`,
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
    ...accepted.checks.map((check) => `Check: ${detail(check)}`),
    ...accepted.scenarios.map((scenario) => `Scenario: ${detail(scenario)}`),
    ...accepted.steps.map((step, index) => `${index + 1}. ${detail(step)}`),
    "Inspect the private report for the full Plan if details are hidden or off screen.",
    "Up/down to select | Enter to review the choice | Esc to cancel",
  ];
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
