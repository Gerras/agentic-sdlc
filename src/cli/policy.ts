import { parseArgs } from "node:util";
import { PolicyAction, PolicyEventKind } from "../controller/policy/routing.js";
import type { PolicyCommand } from "../controller/runs/policy-command.js";

export const PolicyCli = { Status: "status", Observe: "observe", Decide: "decide" } as const;
type PolicyCli = (typeof PolicyCli)[keyof typeof PolicyCli];

const stateDir = "state-dir";
const requestKey = "request-key";
const textOption = { type: "string" } as const;
const runOptions = { run: textOption, [stateDir]: textOption } as const;

export const policyUsage = [
  "agentic-sdlc status --run <uuid> [--state-dir <dir>]",
  "agentic-sdlc observe --run <uuid> --task <id> [--scope <path> ...] [--candidate <commit>] [--action <action>] [--state-dir <dir>]",
  "  For privileged_command and external_effect, supply [--operation <exact operation> --destination <exact destination>].",
  "agentic-sdlc decide --run <uuid> --task <id> --kind <informational|escalate|approve> [--reason <text> | --request-key <key>] [--state-dir <dir>]",
];

function required(value: string | undefined, name: string): string {
  if (!value?.trim()) {
    throw new Error(`Supply a nonempty --${name}`);
  }
  return value;
}

function decision(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      ...runOptions,
      task: textOption,
      kind: textOption,
      reason: textOption,
      [requestKey]: textOption,
    },
  });
  const runId = required(values.run, "run");
  const taskId = required(values.task, "task");
  const { kind } = values;
  let command: PolicyCommand;
  switch (kind) {
    case PolicyEventKind.Approve:
      if (values.reason !== undefined) {
        throw new Error("Approval requires the current request key");
      }
      command = { kind, taskId, requestKey: required(values[requestKey], requestKey) };
      break;
    case PolicyEventKind.Informational:
    case PolicyEventKind.Escalate:
      if (values[requestKey] !== undefined) {
        throw new Error("Only an approval accepts a request key");
      }
      command = { kind, taskId, reason: required(values.reason, "reason") };
      break;
    default:
      throw new Error("Expected an informational, escalate or approve decision");
  }
  return { runId, directory: values[stateDir], command };
}

export async function policyCommand(command: PolicyCli, args: string[]) {
  const { inspectRunPolicy } = await import("../controller/runs/policy-command.js");
  if (command === PolicyCli.Decide) {
    const input = decision(args);
    return inspectRunPolicy(input.runId, input.directory, input.command);
  }
  if (command === PolicyCli.Status) {
    const { values } = parseArgs({ args, options: runOptions });
    return inspectRunPolicy(required(values.run, "run"), values[stateDir]);
  }
  const { values } = parseArgs({
    args,
    options: {
      ...runOptions,
      task: textOption,
      candidate: textOption,
      action: textOption,
      operation: textOption,
      destination: textOption,
      scope: { type: "string", multiple: true },
    },
  });
  if (values.scope === undefined && values.candidate === undefined && values.action === undefined) {
    throw new Error("Supply a requested --scope, a --candidate commit or an --action to inspect");
  }
  const details =
    values.operation === undefined && values.destination === undefined
      ? {}
      : {
          details: {
            operation: required(values.operation, "operation"),
            destination: required(values.destination, "destination"),
          },
        };
  return inspectRunPolicy(required(values.run, "run"), values[stateDir], {
    kind: PolicyEventKind.Observe,
    taskId: required(values.task, "task"),
    scope: values.scope ?? [],
    action: values.action ?? PolicyAction.Edit,
    ...(values.candidate === undefined ? {} : { candidate: values.candidate }),
    ...details,
  });
}
