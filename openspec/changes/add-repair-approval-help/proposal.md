# Explain how to approve a pending repair

## Why

The CLI lists `--decision` in its resume syntax. A developer who sees a run waiting for approval still needs to know what the decision permits, where to find the private token and how to use it.

## What Changes

- Show one worked approval command in ordinary help alongside the existing resume example.
- Tell the developer to inspect the finding and candidate patch, confirm the run is waiting for repair approval and use the token from that run's private report.
- Make it clear that approval permits one repair attempt. Integrating a patch remains a separate decision.

## Capabilities

### New Capabilities

- `cli-help` adds a distinct repair approval scenario alongside the [worked resume command](../add-resume-help-example/specs/cli-help/spec.md). Both changes use the same capability path while the first change awaits archival.

### Modified Capabilities

None.

## Impact

This is a compatible help-only change to `v2/cli.ts`. It preserves existing usage, examples, argument parsing, permissions, billing, workflow decisions and resume behavior. Preparing the demo grants no authority to run a live model or approve a repair.
