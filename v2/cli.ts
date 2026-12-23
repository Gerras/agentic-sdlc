import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const deliveryWorkflow = "delivery";
const subscriptionUsage =
  "agentic-sdlc --qualify-subscription --state-dir <dir> [--resume <run UUID>] [--close-on-input]";

const usage =
  "agentic-sdlc --project <repo> --change <approved-change> [--spec-root openspec] [--revision HEAD] [--state-dir <dir>] [--request-key <key>] [--await-repair-approval] [--max-submissions <count>] [--close-on-input]\nagentic-sdlc --resume <run UUID> --state-dir <dir> [--decision <token>] [--close-on-input]";

/** Parses the ordinary start command and initializes Pi before role dispatch. */
async function main() {
  const { values } = parseArgs({
    options: {
      resume: { type: "string" },
      "qualify-subscription": { type: "boolean" },
      "subscription-delivery": { type: "boolean" },
      "max-submissions": { type: "string" },
      "close-on-input": { type: "boolean" },
      decision: { type: "string" },
      "await-repair-approval": { type: "boolean" },
      project: { type: "string" },
      change: { type: "string" },
      "spec-root": { type: "string" },
      revision: { type: "string" },
      "state-dir": { type: "string" },
      "request-key": { type: "string" },
      workflow: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    console.log(subscriptionUsage);
    console.log("\nResume example:");
    console.log(
      "node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state",
    );
    return;
  }
  const controller = new AbortController();
  const close = () => controller.abort();
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  const input = values["close-on-input"] ? createInterface({ input: process.stdin }) : undefined;
  input?.on("line", (line) => {
    if (line.trim() === "close") {
      close();
    }
  });
  try {
    if (values["qualify-subscription"]) {
      if (
        !values["state-dir"] ||
        values["subscription-delivery"] ||
        values.project !== undefined ||
        values.change !== undefined ||
        values["spec-root"] !== undefined ||
        values.revision !== undefined ||
        values["request-key"] !== undefined ||
        values.workflow !== undefined ||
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
        values["request-key"] !== undefined ||
        values.workflow !== undefined)
    ) {
      throw new Error("Subscription resume cannot override admitted inputs");
    }
    if (values.resume) {
      if (
        !values["state-dir"] ||
        values.change ||
        values["await-repair-approval"] ||
        values["max-submissions"] !== undefined
      ) {
        throw new Error(
          "Resume requires --resume <run UUID> --state-dir <dir> [--decision <token>]",
        );
      }
      const { resume, DeliveryStatus } = await import("./start.js");
      const report = await resume(
        values["state-dir"],
        values.resume,
        values.decision,
        controller.signal,
        live,
      );
      console.log(
        JSON.stringify(
          live ? (await import("./pilot-report.js")).pilotReport(report) : report,
          null,
          2,
        ),
      );
      if (report.status !== DeliveryStatus.Accepted) {
        process.exitCode = 1;
      }
      return;
    }
    if (
      !values.change ||
      (values.workflow ?? deliveryWorkflow) !== deliveryWorkflow ||
      values.decision
    ) {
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
    const { start, DeliveryStatus } = await import("./start.js").catch((error: unknown) => {
      throw new Error("Pi initialization failed", { cause: error });
    });
    const report = await start({
      project: values.project ?? process.cwd(),
      specRoot: values["spec-root"] ?? "openspec",
      revision: values.revision ?? "HEAD",
      change: values.change,
      requestKey: values["request-key"] ?? randomUUID(),
      ...(values["state-dir"] === undefined ? {} : { stateDir: values["state-dir"] }),
      profile: resolve(profile),
      model,
      awaitRepairApproval: values["await-repair-approval"] ?? false,
      ...(values["max-submissions"] === undefined
        ? {}
        : { maximumSubmissions: Number(values["max-submissions"]) }),
      closeSignal: controller.signal,
      subscriptionDelivery: live,
    });
    console.log(
      JSON.stringify(
        live ? (await import("./pilot-report.js")).pilotReport(report) : report,
        null,
        2,
      ),
    );
    if (report.status !== DeliveryStatus.Accepted) {
      process.exitCode = 1;
    }
  } catch (error) {
    if (values["subscription-delivery"]) {
      const { safePilotDiagnostic } = await import("./pilot-report.js");
      console.error(safePilotDiagnostic(error));
      process.exitCode = 1;
      return;
    }
    throw error;
  } finally {
    process.removeListener("SIGINT", close);
    process.removeListener("SIGTERM", close);
    input?.close();
    if (input) {
      process.stdin.pause();
    }
  }
}
try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  if (error instanceof Error && error.cause instanceof Error) {
    console.error(error.cause.message);
  }
  process.exitCode = 1;
}
