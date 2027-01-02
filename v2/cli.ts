import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const subscriptionUsage =
  "agentic-sdlc --qualify-subscription --state-dir <dir> [--resume <run UUID>] [--close-on-input]";
const usage =
  "agentic-sdlc --project <repo> --change <approved-change> [--spec-root openspec] [--revision HEAD] [--state-dir <dir>] [--request-key <key>] [--await-repair-approval] [--max-submissions <count>] [--close-on-input]\nagentic-sdlc --resume <run UUID> --state-dir <dir> [--decision <token>] [--close-on-input]";

/** Parses the ordinary start command and initializes Pi before role dispatch. */
async function main() {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      resume: { type: "string" },
      cancel: { type: "string" },
      controls: { type: "boolean" },
      "qualify-subscription": { type: "boolean" },
      "subscription-delivery": { type: "boolean" },
      "max-submissions": { type: "string" },
      "close-on-input": { type: "boolean" },
      decision: { type: "string" },
      feedback: { type: "string" },
      "review-plan": { type: "boolean" },
      "review-exhaustion": { type: "boolean" },
      "await-repair-approval": { type: "boolean" },
      "await-plan-approval": { type: "boolean" },
      "await-exhaustion-decision": { type: "boolean" },
      "max-traversals": { type: "string" },
      project: { type: "string" },
      change: { type: "string" },
      task: { type: "string" },
      "list-tasks": { type: "boolean" },
      "pick-task": { type: "boolean" },
      "spec-root": { type: "string" },
      revision: { type: "string" },
      "state-dir": { type: "string" },
      "request-key": { type: "string" },
      workflow: { type: "string" },
      "from-plan": { type: "string" },
      help: { type: "boolean", short: "h" },
      history: { type: "boolean" },
    },
  });
  if (values.help) {
    const resumeExample = import.meta.main
      ? "node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state"
      : "agentic-sdlc start --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir EXTERNAL_RUN_STATE";
    console.log(usage);
    console.log(subscriptionUsage);
    console.log("Local start: use --task <id> or --pick-task to select one eligible task.");
    console.log("--workflow plan saves a Plan. Use --from-plan <run UUID> to deliver it.");
    console.log("Inspect tasks: --list-tasks --change <change> [--revision HEAD]");
    console.log("Resume on a terminal with --review-plan or --review-exhaustion.");
    console.log(
      "Local start: --await-plan-approval pauses before Implement. Resume with --decision approve:<pending-token>, stop:<pending-token> or revise:<pending-token> when offered. Add optional --feedback <text>.",
    );
    console.log(
      "Local start: --await-exhaustion-decision [--max-traversals 2]. Resume with --decision stop:<pending-token> or replan:<pending-token> when offered. Add optional --feedback <text>.",
    );
    console.log(
      "Delivery controls: add --controls to start or resume. Terminal: p pause, Ctrl+X cancel, Ctrl+C close. Redirected input: pause, cancel or close on a separate line.",
    );
    console.log("agentic-sdlc --cancel <run UUID> --state-dir <dir> [--subscription-delivery]");
    console.log(
      "agentic-sdlc --history --state-dir <dir> --change <change> [--project <repo>] [--spec-root openspec]",
    );
    console.log("\nResume example:");
    console.log(resumeExample);
    console.log("\nRepair approval example:");
    console.log(
      "Confirm pending.kind is approve-repair. Inspect the failed check or review finding, then review the candidate patch before using pending.token from the same run's private report.json.",
    );
    console.log(`${resumeExample} --decision "<pending-token>"`);
    console.log(
      "Replace the example run UUID, state directory, and token with your run's values. Keep the token private; withhold the decision to leave the run waiting.",
    );
    console.log(
      "Add --subscription-delivery on resume only if the run originally started with that flag.",
    );
    console.log(
      "Approval permits one repair attempt. You decide whether to integrate the patch. Help does not open a saved run or submit a decision.",
    );
    return;
  }
  const controls = await import("./cli-controls.js");
  controls.validateControls(values, tokens);
  const target = {
    project: values.project ?? process.cwd(),
    specRoot: values["spec-root"] ?? "openspec",
    revision: values.revision ?? "HEAD",
  };
  const picking = Boolean(values["pick-task"]);
  if ((values["list-tasks"] || picking) && values.change) {
    const { selectTask } = await import("./cli-picker.js");
    const selection = await selectTask({ ...target, change: values.change }, picking);
    if (!selection) {
      return;
    }
    Object.assign(target, { revision: selection.base, project: selection.project });
    values.task = selection.taskId;
  }
  const controller = controls.cliControls(!!values.controls, !!values["close-on-input"]);
  try {
    if (values.history && values["state-dir"] && values.change) {
      const { history } = await import("./run-history.js");
      const { project, specRoot } = target;
      const report = await history(values["state-dir"], project, specRoot, values.change);
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (values["qualify-subscription"]) {
      if (
        !values["state-dir"] ||
        values["subscription-delivery"] ||
        values.project !== undefined ||
        values.change !== undefined ||
        values["spec-root"] !== undefined ||
        values.revision !== undefined ||
        values["request-key"] !== undefined ||
        values["await-repair-approval"] !== undefined ||
        values["max-submissions"] !== undefined ||
        values.decision !== undefined
      ) {
        throw new Error(subscriptionUsage);
      }
      const { qualifySubscription } = await import("./subscription-host.js");
      const { ProbeStatus } = await import("./subscription-report.js");
      const report = await qualifySubscription(
        values["state-dir"],
        values.resume,
        controller.signal,
      );
      console.log(JSON.stringify(report, null, 2));
      if (report.status !== ProbeStatus.Qualified) {
        process.exitCode = 1;
      }
      return;
    }
    const live = values["subscription-delivery"] === true;
    if (values.cancel) {
      const { cancelDelivery } = await import("./cli-controls.js");
      return await cancelDelivery(values["state-dir"], values.cancel, live);
    }
    if (
      live &&
      (!values["state-dir"] ||
        (!values.resume &&
          (!values.project || !values.revision || values["max-submissions"] === undefined)))
    ) {
      throw new Error(
        "Subscription delivery requires explicit project, commit, state directory and budget",
      );
    }
    if (
      live &&
      values.resume &&
      (values.project !== undefined ||
        values.revision !== undefined ||
        values["spec-root"] !== undefined ||
        values["request-key"] !== undefined)
    ) {
      throw new Error("Subscription resume cannot override admitted inputs");
    }
    if (values.resume && values["state-dir"]) {
      const { resume } = await import("./start.js");
      const { deliveryCommand } = await import("./cli-report.js");
      const { "state-dir": stateDir, resume: runId } = values;
      let decision = controls.operatorInput(values.decision, values.feedback);
      if (values["review-plan"] || values["review-exhaustion"]) {
        const { reviewDecision } = await import("./cli-plan.js");
        decision = await reviewDecision(stateDir, runId, Boolean(values["review-exhaustion"]));
        if (!decision) {
          return;
        }
      }
      await deliveryCommand(
        (context) => resume(stateDir, runId, decision, controller.signal, live, context),
        live,
        controller.dispose,
      );
      return;
    }
    if (!values.change || values.decision) {
      throw new Error(usage);
    }
    const profile = live
      ? (await import("./subscription-session.js")).subscriptionProfile()
      : process.env.AGENTIC_SDLC_PI_PROFILE;
    const model = live
      ? (await import("./subscription-policy.js")).subscriptionRoute.model
      : process.env.AGENTIC_SDLC_PI_MODEL;
    if (!profile || !model) {
      throw new Error(
        "Pi initialization failed: specify AGENTIC_SDLC_PI_PROFILE and AGENTIC_SDLC_PI_MODEL",
      );
    }
    const { start } = await import("./start.js").catch((error: unknown) => {
      throw new Error("Pi initialization failed", { cause: error });
    });
    const { "max-traversals": maxTraversals, "max-submissions": maxSubmissions } = values;
    const request = {
      ...target,
      workflow: controls.selectedWorkflow(values.workflow),
      ...(values["from-plan"] === undefined ? {} : { fromPlan: values["from-plan"] }),
      change: values.change,
      ...(values.task === undefined ? {} : { taskId: values.task }),
      requestKey: values["request-key"] ?? randomUUID(),
      ...(values["state-dir"] === undefined ? {} : { stateDir: values["state-dir"] }),
      profile: resolve(profile),
      model,
      awaitRepairApproval: values["await-repair-approval"] ?? false,
      awaitPlanApproval: values["await-plan-approval"] ?? false,
      awaitExhaustionDecision: values["await-exhaustion-decision"] ?? false,
      ...(maxTraversals === undefined ? {} : { maximumTraversals: Number(maxTraversals) }),
      ...(maxSubmissions === undefined ? {} : { maximumSubmissions: Number(maxSubmissions) }),
      closeSignal: controller.signal,
      subscriptionDelivery: live,
    };
    const { deliveryCommand } = await import("./cli-report.js");
    await deliveryCommand((context) => start(request, context), live, controller.dispose);
  } catch (error) {
    if (values["subscription-delivery"]) {
      const { safePilotDiagnostic } = await import("./pilot-report.js");
      console.error(safePilotDiagnostic(error));
      process.exitCode = 1;
      return;
    }
    throw error;
  } finally {
    controller.dispose();
  }
}
try {
  await main();
} catch (error) {
  if (process.stdout.isTTY || process.stderr.isTTY) {
    console.error((await import("./cli-report.js")).terminalDiagnostic(error));
  } else {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof Error && error.cause instanceof Error) {
      console.error(error.cause.message);
    }
  }
  process.exitCode = 1;
}
