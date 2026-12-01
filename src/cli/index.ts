#!/usr/bin/env node
import { parseArgs } from "node:util";
import { startIntake } from "../controller/intake/start.js";

const usage =
  "Usage: agentic-sdlc start --change <id> [--project <repo>] [--spec-root <openspec-dir>] [--requirement <text>]";

async function main(argv: string[]) {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    console.log(usage);
    return;
  }
  const [command, ...args] = argv;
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
  const result = await startIntake({
    project: values.project,
    specRoot: values["spec-root"],
    change: values.change,
    ...(values.requirement === undefined ? {} : { requirement: values.requirement }),
  });
  console.log(JSON.stringify(result, null, 2));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
