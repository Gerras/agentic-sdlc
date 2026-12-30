import { createInterface } from "node:readline";
import { isKeyRelease, isKeyRepeat, matchesKey, ProcessTerminal } from "@earendil-works/pi-tui";
import { ControlAction, OperatorRequest } from "./control.js";
import { Workflow } from "./durable-contract.js";

/** Keeps the explicit workflow selection local to new starts. */
export function selectedWorkflow(value?: string) {
  const workflow = value ?? Workflow.Delivery;
  if (workflow !== Workflow.Delivery && workflow !== Workflow.Plan) {
    throw new Error("Unknown workflow");
  }
  return workflow;
}

/** Addresses a dormant run without selecting a new task or waking its ordinary delivery phases. */
export async function cancelDelivery(directory: string | undefined, runId: string, live: boolean) {
  if (!directory) {
    throw new Error("Cancel requires --cancel <run UUID> --state-dir <dir>");
  }
  const { resume } = await import("./start.js");
  const { deliveryCommand } = await import("./cli-report.js");
  const signal = AbortSignal.abort(OperatorRequest.Cancel);
  await deliveryCommand(
    (context) => resume(directory, runId, undefined, signal, live, context),
    live,
  );
}

/** Keeps feedback attached to its local decision when the CLI hands it to the owner. */
export function operatorInput(decision?: string, feedback?: string) {
  return decision && feedback !== undefined ? { token: decision, feedback } : decision;
}

/** Keeps start-only policy and dormant cancellation separate from resume and qualification. */
export function validateControls(values: Record<string, unknown>, tokens: readonly object[]) {
  const taskCount = tokens.filter((token) => "name" in token && token.name === "task").length;
  for (const option of ["workflow", "from-plan"]) {
    if (tokens.filter((token) => "name" in token && token.name === option).length > 1) {
      throw new Error(`Select exactly one --${option}`);
    }
  }
  if (
    (values.workflow !== undefined || values["from-plan"] !== undefined) &&
    (values.resume ||
      values.history ||
      values["subscription-delivery"] ||
      values["qualify-subscription"])
  ) {
    throw new Error("--workflow and --from-plan require a local start");
  }
  if (values["review-plan"] || values["review-exhaustion"]) {
    const prompt = values["review-plan"] ? "review-plan" : "review-exhaustion";
    const allowed = ["resume", "state-dir", prompt];
    if (!values.resume || Object.keys(values).some((key) => !allowed.includes(key))) {
      throw new Error(`--${prompt} requires a local run UUID and state directory`);
    }
  }
  if (
    values.resume &&
    !values["qualify-subscription"] &&
    (!values["state-dir"] ||
      values.change ||
      values["await-repair-approval"] ||
      values["max-submissions"] !== undefined)
  ) {
    throw new Error("Resume requires --resume <run UUID> --state-dir <dir> [--decision <token>]");
  }
  if (
    values.feedback !== undefined &&
    (!values.resume ||
      !values.decision ||
      values["subscription-delivery"] ||
      values["qualify-subscription"])
  ) {
    throw new Error("--feedback requires a local Plan or Review decision on resume");
  }
  if (taskCount > 1) {
    throw new Error("Select exactly one --task");
  }
  if (values["list-tasks"]) {
    const allowed = ["list-tasks", "project", "change", "revision", "spec-root"];
    if (!values.change || Object.keys(values).some((key) => !allowed.includes(key))) {
      throw new Error("--list-tasks requires an explicit change and local inspection inputs only");
    }
  }
  if (
    values.history &&
    (!values["state-dir"] ||
      !values.change ||
      values.resume ||
      values["qualify-subscription"] ||
      values.decision ||
      values["request-key"] ||
      values.revision ||
      values.workflow ||
      values["await-repair-approval"] ||
      values["max-submissions"] !== undefined ||
      values["close-on-input"])
  ) {
    throw new Error(
      "History requires --history --state-dir <dir> --change <change> [--project <repo>] [--spec-root openspec]",
    );
  }
  if (values["pick-task"] && (!values.change || values.task !== undefined || values.decision)) {
    throw new Error("--pick-task requires an explicit change and no other task or decision");
  }
  if (
    (values.task !== undefined || values["pick-task"] || values["await-plan-approval"]) &&
    (values.resume ||
      values.history ||
      values["qualify-subscription"] ||
      values["subscription-delivery"])
  ) {
    throw new Error("Task selection and Plan approval require a local delivery start");
  }
  if (
    (values["await-exhaustion-decision"] || values["max-traversals"] !== undefined) &&
    (values.resume ||
      values.history ||
      values["qualify-subscription"] ||
      values["subscription-delivery"])
  ) {
    throw new Error("Exhaustion decisions require a local delivery start");
  }
  if (values.controls && (values.history || values["qualify-subscription"])) {
    throw new Error("Controls require a delivery start or resume");
  }
  const allowed = ["cancel", "state-dir", "subscription-delivery"];
  if (
    values.cancel !== undefined &&
    (!values.cancel || Object.keys(values).some((key) => !allowed.includes(key)))
  ) {
    throw new Error("Cancel requires a single run UUID and its original delivery route");
  }
}

/** Connects one explicit input channel to the owning CLI's shutdown signal and restores it on exit. */
export function cliControls(enabled: boolean, legacyClose: boolean) {
  if (enabled && legacyClose) {
    throw new Error("Choose either --controls or --close-on-input");
  }
  const controller = new AbortController();
  const close = () => controller.abort();
  /** A request is provisional until the owner closes or joins its native tasks. */
  function request(action: typeof ControlAction.Pause | typeof ControlAction.Cancel) {
    if (controller.signal.aborted) {
      return;
    }
    controller.abort(
      action === ControlAction.Pause ? OperatorRequest.Pause : OperatorRequest.Cancel,
    );
    if (process.stderr.isTTY) {
      try {
        process.stderr.write(
          `[pi] ${action === ControlAction.Pause ? "Pause" : "Cancel"} requested. Waiting for native tasks.\n`,
        );
      } catch {
        // A failed display cannot revoke the request.
      }
    }
  }
  let terminal =
    enabled && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY
      ? new ProcessTerminal()
      : undefined;
  const input =
    !terminal && (enabled || legacyClose)
      ? createInterface({ input: process.stdin, terminal: false })
      : undefined;
  input?.on("line", (line) => {
    if (legacyClose && line.trim() === ControlAction.Close) {
      close();
    }
    // readline also emits an unterminated final fragment at EOF. Never authorize it.
    if (!enabled || process.stdin.readableEnded) {
      return;
    }
    if (line === ControlAction.Pause) {
      request(ControlAction.Pause);
    } else if (line === ControlAction.Cancel) {
      request(ControlAction.Cancel);
    } else if (line === ControlAction.Close) {
      close();
    }
  });
  if (terminal) {
    terminal.start(
      (key) => {
        if (key.startsWith("\x1b[200~") || isKeyRelease(key) || isKeyRepeat(key)) {
          return;
        }
        if (matchesKey(key, "p")) {
          request(ControlAction.Pause);
        } else if (matchesKey(key, "ctrl+x")) {
          request(ControlAction.Cancel);
        } else if (matchesKey(key, "ctrl+c")) {
          close();
        }
      },
      () => {},
    );
    process.stderr.write("[pi] p pause | Ctrl+X cancel | Ctrl+C close\n");
  }
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  return {
    signal: controller.signal,
    /** Removes input ownership even when a command fails or a native task parks. */
    dispose() {
      process.removeListener("SIGINT", close);
      process.removeListener("SIGTERM", close);
      try {
        terminal?.stop();
      } catch {
        // A disconnected terminal cannot change a committed outcome.
      }
      terminal = undefined;
      input?.close();
      if (input) {
        process.stdin.pause();
      }
    },
  };
}
