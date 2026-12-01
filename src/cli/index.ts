#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

const usage = [
  "agentic-sdlc start --change <id> [--project <repo>] [--spec-root <openspec-dir>]",
  "  [--requirement <text>] [--request-key <key>] [--revision <base>] [--workflow delivery] [--state-dir <dir>]",
  "agentic-sdlc resume --run <uuid> [--state-dir <dir>]",
].join("\n");

async function main(argv: string[]) {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    console.log(usage);
    return;
  }
  const [command, ...args] = argv;
  if (command === "resume") {
    const { values } = parseArgs({
      args,
      options: {
        run: { type: "string" },
        "state-dir": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(usage);
      return;
    }
    if (!values.run) {
      throw new Error(usage);
    }
    const abort = new AbortController();
    process.once("SIGINT", () => abort.abort());
    const { resumeRun } = await import("../controller/runs/resume-run.js");
    const result = await resumeRun(values.run, values["state-dir"], undefined, abort.signal);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command !== "start") {
    throw new Error(usage);
  }
  const { values } = parseArgs({
    args,
    options: {
      project: { type: "string", default: process.cwd() },
      "spec-root": { type: "string", default: "openspec" },
      change: { type: "string" },
      requirement: { type: "string" },
      "request-key": { type: "string" },
      revision: { type: "string" },
      workflow: { type: "string" },
      "state-dir": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.change) {
    throw new Error(usage);
  }
  const requestKey = values["request-key"] ?? randomUUID();
  if (values["request-key"] === undefined) {
    process.stderr.write(`Start request key: ${requestKey}\n`);
  }
  const { startRun } = await import("../controller/runs/start-run.js");
  const result = await startRun(
    {
      project: values.project,
      specRoot: values["spec-root"],
      change: values.change,
      ...(values.requirement === undefined ? {} : { requirement: values.requirement }),
      ...(values.workflow === undefined ? {} : { workflow: values.workflow }),
      ...(values.revision === undefined ? {} : { revision: values.revision }),
    },
    requestKey,
    values["state-dir"],
  );
  console.log(JSON.stringify(result, null, 2));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
