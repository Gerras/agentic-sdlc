#!/usr/bin/env node
// Keep the caller's working directory, Pi terminal, signal handlers and process identity.
const usage = [
  "agentic-sdlc start [options]",
  "agentic-sdlc start --request <description> [--request-key <key>] [--max-submissions <limit>] [--private-setup]",
  "agentic-sdlc start --continue-request <run UUID> [--turn <token> (--answer <text> | --approve)]",
  "Run agentic-sdlc start in your project to inspect a change, choose a task or reopen a report.",
  "The picker uses ~/.agentic-sdlc/runs unless you set AGENTIC_SDLC_STATE_DIR.",
  "For explicit resumes, replace EXTERNAL_RUN_STATE with the directory used for the run.",
].join("\n");
const Command = { Start: "start", Help: "--help", ShortHelp: "-h" } as const;
const [command, ...args] = process.argv.slice(2);
if (command === Command.Start && args.length === 0) {
  const { browse } = await import("./cli-changes.js");
  const selected = await browse();
  if (selected) {
    const { selectDelivery } = await import("./cli-project.js");
    await selectDelivery(selected);
  }
} else if (
  command === Command.Start &&
  args.some((arg) => /^--(?:request|continue-request)(?:=|$)/u.test(arg))
) {
  const { requestCommand } = await import("./cli-request.js");
  await requestCommand(args);
} else if (!command || command === Command.Help || command === Command.ShortHelp) {
  console.log(usage);
  console.log("Run agentic-sdlc start --help for task selection, delivery and resume options.");
} else if (command === Command.Start || command.startsWith("-")) {
  // The existing CLI owns every option, including validation of repeated and conflicting flags.
  if (command === Command.Start) {
    if (args[0] === Command.Help || args[0] === Command.ShortHelp) {
      console.log(usage);
    }
    process.argv.splice(2, 1);
  }
  await import("./cli.js");
} else {
  console.error(usage);
  process.exitCode = 1;
}
