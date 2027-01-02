#!/usr/bin/env node
// Keep the caller's working directory, Pi terminal, signal handlers and process identity.
const usage =
  "agentic-sdlc start [options]\nRun start without options to inspect committed changes and confirm a local task.";
const Command = { Start: "start", Help: "--help", ShortHelp: "-h" } as const;
const [command, ...args] = process.argv.slice(2);
if (command === Command.Start && args.length === 0) {
  const { browse } = await import("./cli-changes.js");
  const selected = await browse();
  if (selected) {
    const { selectDelivery } = await import("./cli-project.js");
    await selectDelivery(selected);
  }
} else if (!command || command === Command.Help || command === Command.ShortHelp) {
  console.log(usage);
  console.log("Run agentic-sdlc start --help for task selection, delivery and resume options.");
} else if (command === Command.Start || command.startsWith("-")) {
  // The existing CLI owns every option, including validation of repeated and conflicting flags.
  if (command === Command.Start) {
    process.argv.splice(2, 1);
  }
  await import("./cli.js");
} else {
  console.error(usage);
  process.exitCode = 1;
}
