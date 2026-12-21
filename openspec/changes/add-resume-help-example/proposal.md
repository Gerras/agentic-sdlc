# Add a worked resume example to CLI help

## Why

A developer reopening a delivery run must translate the placeholders in the resume synopsis into a usable command. Show one concrete command using an illustrative run UUID and a state directory relative to the harness.

## What Changes

- Add one worked resume command to the ordinary CLI help output.
- Preserve the existing start and resume usage lines and options.

## Capabilities

### New Capabilities

- `cli-help`: Discover how to reopen an existing delivery run from the command's help output.

### Modified Capabilities

None.

## Impact

Only `v2/cli.ts` is in implementation scope. This is a compatible help-text addition. No changes to run state, dispatch, permissions, providers, dependencies or argument parsing are needed.
