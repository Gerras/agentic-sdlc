# Design

## Context

The public start script runs the compiled `v2/cli.ts` entry module. Its help branch returns before loading the delivery runtime.

## Goals / Non-Goals

- Keep the implementation confined to the existing CLI usage text.
- Require a directly observed help exit and output from the pinned candidate.
- Preserve argument parsing, runtime behavior, and dependencies.

## Decisions

- Extend the CLI usage text with the worked command from the scenario. The illustrative UUID and relative state directory are placeholders a developer can replace with their own values.
- Use the protected [resume-help scenario](resume-help.test.mjs) as the named pre-review check. The check launches the same TypeScript entry module directly on the pinned Node 24 Linux runner, using native type stripping. The branch executes without compiling the repository or installing dependencies inside the read-only, networkless check.
- For supervised delivery, independently build the resulting patch and run the normal package help command and repository checks. The isolated scenario alone does not establish that a compiled distribution is current.

## Risks / Trade-offs

The illustrative command does not refer to an existing run. It is help text only; execution with that UUID would require a matching run in the named state directory. The example assumes the working directory is the harness repository.
