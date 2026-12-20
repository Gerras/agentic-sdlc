import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const deliveryWorkflow = "delivery";

const usage =
  "agentic-sdlc --project <repo> --change <approved-change> [--spec-root openspec] [--revision HEAD] [--state-dir <dir>] [--request-key <key>]";

/** Parses the ordinary start command and initializes Pi before role dispatch. */
async function main() {
  const { values } = parseArgs({
    options: {
      project: { type: "string", default: process.cwd() },
      change: { type: "string" },
      "spec-root": { type: "string", default: "openspec" },
      revision: { type: "string", default: "HEAD" },
      "state-dir": { type: "string" },
      "request-key": { type: "string" },
      workflow: { type: "string", default: deliveryWorkflow },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.change || values.workflow !== deliveryWorkflow) {
    throw new Error(usage);
  }
  const profile = process.env.AGENTIC_SDLC_PI_PROFILE;
  const model = process.env.AGENTIC_SDLC_PI_MODEL;
  if (!profile || !model) {
    throw new Error(
      "Pi initialization failed: specify AGENTIC_SDLC_PI_PROFILE and AGENTIC_SDLC_PI_MODEL",
    );
  }
  const { start, DeliveryStatus } = await import("./start.js").catch((error: unknown) => {
    throw new Error("Pi initialization failed", { cause: error });
  });
  const report = await start({
    project: values.project,
    specRoot: values["spec-root"],
    revision: values.revision,
    change: values.change,
    requestKey: values["request-key"] ?? randomUUID(),
    ...(values["state-dir"] === undefined ? {} : { stateDir: values["state-dir"] }),
    profile: resolve(profile),
    model,
  });
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== DeliveryStatus.Accepted) {
    process.exitCode = 1;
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
