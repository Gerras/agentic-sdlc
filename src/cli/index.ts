#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { PolicyCli, policyCommand, policyUsage } from "./policy.js";

const Command = { Start: "start", Resume: "resume" } as const;
const helpOption = { type: "boolean", short: "h" } as const;
const helpFlags = new Set(["--help", `-${helpOption.short}`]);
const stateDirOption = "state-dir";
const requestKeyOption = "request-key";
const specRootOption = "spec-root";

const usage = [
  `agentic-sdlc ${Command.Start} --change <id> [--project <repo>] [--spec-root <openspec-dir>]`,
  "  [--requirement <text>] [--request-key <key>] [--revision <base>] [--workflow delivery] [--state-dir <dir>]",
  `agentic-sdlc ${Command.Resume} --run <uuid> [--state-dir <dir>]`,
  ...policyUsage,
].join("\n");

async function main(argv: string[]) {
  const [command, ...args] = argv;
  if (command !== undefined && args.length === 0 && helpFlags.has(command)) {
    console.log(usage);
    return;
  }
  if (
    command === PolicyCli.Status ||
    command === PolicyCli.Observe ||
    command === PolicyCli.Decide
  ) {
    if (args.length === 1 && args[0] !== undefined && helpFlags.has(args[0])) {
      console.log(usage);
      return;
    }
    console.log(JSON.stringify(await policyCommand(command, args), null, 2));
    return;
  }
  if (command === Command.Resume) {
    const { values } = parseArgs({
      args,
      options: {
        run: { type: "string" },
        [stateDirOption]: { type: "string" },
        help: helpOption,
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
    const result = await resumeRun(values.run, values[stateDirOption], undefined, abort.signal);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command !== Command.Start) {
    throw new Error(usage);
  }
  const { values } = parseArgs({
    args,
    options: {
      project: { type: "string", default: process.cwd() },
      [specRootOption]: { type: "string", default: "openspec" },
      change: { type: "string" },
      requirement: { type: "string" },
      [requestKeyOption]: { type: "string" },
      revision: { type: "string" },
      workflow: { type: "string" },
      [stateDirOption]: { type: "string" },
      help: helpOption,
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.change) {
    throw new Error(usage);
  }
  const requestKey = values[requestKeyOption] ?? randomUUID();
  if (values[requestKeyOption] === undefined) {
    process.stderr.write(`Start request key: ${requestKey}\n`);
  }
  const { startRun } = await import("../controller/runs/start-run.js");
  const result = await startRun(
    {
      project: values.project,
      specRoot: values[specRootOption],
      change: values.change,
      ...(values.requirement === undefined ? {} : { requirement: values.requirement }),
      ...(values.workflow === undefined ? {} : { workflow: values.workflow }),
      ...(values.revision === undefined ? {} : { revision: values.revision }),
    },
    requestKey,
    values[stateDirOption],
  );
  console.log(JSON.stringify(result, null, 2));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
